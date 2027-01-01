/**
 * @module core/history/verification-receipts
 *
 * Remembers which bytes of a history stream a full verification accepted, so that
 * a strict check replays only what was appended since (pm-29ymfn). A receipt is
 * bound to the SHA-256 of those bytes: a changed, reordered, truncated or foreign
 * stream has other bytes and is replayed in full. What it says about the last record
 * has to agree with that record. It holds no finding, only the success of a check, and for the release that wrote it, because another release
 * may verify by other rules. So no write to a stream has to invalidate it.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readOptionalRegularFile, writeFileAtomic } from "../fs/fs-utils.js";
import { resolvePmCliVersion } from "../packages/root.js";
import type { HistoryEntry } from "../../types/index.js";
import { HISTORY_HASH_ALGORITHMS, resolveHistoryHashAlgorithm, type HistoryHashAlgorithm } from "./digest.js";
import { SUPPORTED_HISTORY_ITEM_HASH_VERSIONS, type HistoryItemHashVersion } from "./history.js";

/** File of the receipts below the tracker root. */
export const HISTORY_VERIFICATION_RECEIPTS_PATH = "runtime/history-verification-receipts.json";

/** Raised when the rules of verification change without a release, as in a development build. */
const RECEIPT_FORMAT = 1;

/** One accepted stream: its first bytes, and what the walk had settled at their end. */
export interface HistoryVerificationReceipt {
  /** Number of bytes the digest covers. */
  bytes: number;
  /** SHA-256 of those bytes. */
  sha256: string;
  /** Item hash of the last entry in them. */
  after_hash: string;
  /** Epoch the last entry was verified under. */
  item_hash_version: HistoryItemHashVersion;
  /** Digest algorithm of the last entry. */
  hash_algorithm: HistoryHashAlgorithm;
}

/**
 * The build and the surroundings whose rules a receipt stands for. Canonical items sort some of their lists by the
 * rules of a language and by times that can lack a zone, so their hashes depend on both (pm-locale-dependent-history-hashes),
 * and how deep a value may be nested depends on the version of Node.
 */
const receiptIssuer = (): Record<string, unknown> => ({
  format: RECEIPT_FORMAT,
  release: resolvePmCliVersion(import.meta.url, ["../../.."]),
  runtime: [process.version, process.versions.icu, process.versions.tz, new Intl.Collator().resolvedOptions().locale, new Intl.DateTimeFormat().resolvedOptions().timeZone].join(" "),
});

/** Digest of stream bytes as a receipt holds it. */
export function digestStreamBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Whether a stored value is a receipt this build can use. */
function isReceipt(value: unknown): value is HistoryVerificationReceipt {
  const receipt = value as Partial<HistoryVerificationReceipt> | null;
  return typeof receipt === "object" && receipt !== null
    && Number.isSafeInteger(receipt.bytes) && receipt.bytes! > 0
    && typeof receipt.sha256 === "string" && typeof receipt.after_hash === "string"
    && (SUPPORTED_HISTORY_ITEM_HASH_VERSIONS as readonly unknown[]).includes(receipt.item_hash_version)
    && (HISTORY_HASH_ALGORITHMS as readonly unknown[]).includes(receipt.hash_algorithm);
}

/** Read the receipts this release wrote; none when the file is absent, damaged, no regular file, or of another release. */
async function loadReceipts(file: string): Promise<Map<string, HistoryVerificationReceipt>> {
  try {
    const stored = JSON.parse((await readOptionalRegularFile(file))!) as Record<string, unknown> & { streams: Record<string, unknown> };
    const isOfThisBuild = Object.entries(receiptIssuer()).every(([key, value]) => stored[key] === value);
    return new Map(isOfThisBuild ? Object.entries(stored.streams).filter((entry): entry is [string, HistoryVerificationReceipt] => isReceipt(entry[1])) : []);
  } catch {
    // Without receipts every stream is replayed in full.
    return new Map();
  }
}

/** The receipts of one tracker during a scan, by stream. They are read with the first stream that needs one. */
export class HistoryVerificationReceipts {
  readonly #file: string | undefined;
  #streams: Promise<Map<string, HistoryVerificationReceipt>> | undefined;
  #changed = false;

  /** Without a tracker there are no receipts, and none are kept. */
  constructor(pmRoot?: string) {
    this.#file = pmRoot === undefined ? undefined : path.join(pmRoot, HISTORY_VERIFICATION_RECEIPTS_PATH);
  }

  #load(): Promise<Map<string, HistoryVerificationReceipt>> {
    return (this.#streams ??= this.#file === undefined ? Promise.resolve(new Map<string, HistoryVerificationReceipt>()) : loadReceipts(this.#file));
  }

  /** The receipt of a stream. */
  async get(stream: string): Promise<HistoryVerificationReceipt | undefined> {
    return (await this.#load()).get(stream);
  }

  /** Replace the receipt of a stream that verified. One that fails keeps its receipt, which says nothing about other bytes. */
  async set(stream: string, receipt: HistoryVerificationReceipt): Promise<void> {
    (await this.#load()).set(stream, receipt);
    this.#changed = true;
  }

  /**
   * Store the receipts of the streams that still exist, when any changed. A scan that needed none leaves the file alone,
   * and no scan fails because this local file cannot be written or something else stands in its place.
   */
  async store(existing: ReadonlySet<string>): Promise<void> {
    if (this.#file === undefined || this.#streams === undefined) return;
    const streams = await this.#streams;
    const kept = [...streams].filter(([stream]) => existing.has(stream));
    if (!this.#changed && kept.length === streams.size) return;
    try {
      await readOptionalRegularFile(this.#file);
      await fs.mkdir(path.dirname(this.#file), { recursive: true });
      await writeFileAtomic(this.#file, JSON.stringify({ ...receiptIssuer(), streams: Object.fromEntries(kept) }));
    } catch {
      // The next scan replays the streams in full.
    }
  }
}

/** Whether the last record of the bytes a receipt covers says the same as the receipt about its hash, its epoch and its algorithm. */
function agreesWithLastRecord(receipt: HistoryVerificationReceipt, covered: Buffer): boolean {
  const text = covered.toString("utf8", covered.lastIndexOf(0x0a, covered.length - 2) + 1).trim();
  try {
    const last = JSON.parse(text) as HistoryEntry;
    return last.after_hash === receipt.after_hash
      && (last.item_hash_version ?? receipt.item_hash_version) === receipt.item_hash_version
      && resolveHistoryHashAlgorithm(last.hash_algorithm) === receipt.hash_algorithm;
  } catch {
    return false;
  }
}

/** How much of a stream a receipt covers: all its bytes, its first ones, or nothing. */
export function matchHistoryVerificationReceipt(receipt: HistoryVerificationReceipt | undefined, stream: Buffer, sha256: string): "all" | "prefix" | "none" {
  if (receipt === undefined || receipt.bytes > stream.length) return "none";
  const covered = stream.subarray(0, receipt.bytes);
  const isWhole = covered.length === stream.length;
  // A line without its end can be continued by the next write, so a receipt for the first bytes has to end with one.
  const isSame = isWhole ? receipt.sha256 === sha256 : stream[receipt.bytes - 1] === 0x0a && digestStreamBytes(covered) === receipt.sha256;
  if (!isSame || !agreesWithLastRecord(receipt, covered)) return "none";
  return isWhole ? "all" : "prefix";
}
