/**
 * @module core/history/verification-receipts
 *
 * Remembers which bytes of a history stream a full verification accepted, so that
 * a strict check replays only what was appended since (pm-29ymfn). A receipt is
 * bound to the SHA-256 of those bytes: a changed, reordered, truncated or foreign
 * stream has other bytes and is replayed in full. It holds no finding, only the
 * success of a check, and for the release that wrote it, because another release
 * may verify by other rules. So no write to a stream has to invalidate it.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../fs/fs-utils.js";
import { resolvePmCliVersion } from "../packages/root.js";
import { HISTORY_HASH_ALGORITHMS, type HistoryHashAlgorithm } from "./digest.js";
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

/** The build whose rules a receipt stands for. */
const receiptIssuer = (): { format: number; release: string | null } => ({ format: RECEIPT_FORMAT, release: resolvePmCliVersion(import.meta.url, ["../../.."]) ?? null });

/** The receipts of one tracker during a scan, by stream. */
export class HistoryVerificationReceipts {
  #changed = false;

  constructor(private readonly streams = new Map<string, HistoryVerificationReceipt>()) {}

  /** The receipt of a stream. */
  get(stream: string): HistoryVerificationReceipt | undefined {
    return this.streams.get(stream);
  }

  /** Replace the receipt of a stream that verified. One that fails keeps its receipt, which says nothing about other bytes. */
  set(stream: string, receipt: HistoryVerificationReceipt): void {
    this.streams.set(stream, receipt);
    this.#changed = true;
  }

  /** Store the receipts of the streams that still exist, when any changed. A scan never fails because this local file cannot be written. */
  async store(pmRoot: string, existing: ReadonlySet<string>): Promise<void> {
    const kept = [...this.streams].filter(([stream]) => existing.has(stream));
    if (!this.#changed && kept.length === this.streams.size) return;
    const file = path.join(pmRoot, HISTORY_VERIFICATION_RECEIPTS_PATH);
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await writeFileAtomic(file, JSON.stringify({ ...receiptIssuer(), streams: Object.fromEntries(kept) }));
    } catch {
      // The next scan replays the streams in full.
    }
  }
}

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

/** Read the receipts this release wrote; none when the file is absent, damaged or of another release. */
export async function loadHistoryVerificationReceipts(pmRoot: string): Promise<HistoryVerificationReceipts> {
  try {
    const stored = JSON.parse(await fs.readFile(path.join(pmRoot, HISTORY_VERIFICATION_RECEIPTS_PATH), "utf8")) as { format?: unknown; release?: unknown; streams?: Record<string, unknown> };
    const { format, release } = receiptIssuer();
    if (stored.format === format && stored.release === release) return new HistoryVerificationReceipts(new Map(Object.entries(stored.streams!).filter((entry): entry is [string, HistoryVerificationReceipt] => isReceipt(entry[1]))));
  } catch {
    // Without receipts every stream is replayed in full.
  }
  return new HistoryVerificationReceipts();
}

/** How much of a stream a receipt covers: all its bytes, its first ones, or nothing. */
export function matchHistoryVerificationReceipt(receipt: HistoryVerificationReceipt | undefined, stream: Buffer, sha256: string): "all" | "prefix" | "none" {
  if (receipt === undefined || receipt.bytes > stream.length) return "none";
  if (receipt.bytes === stream.length) return receipt.sha256 === sha256 ? "all" : "none";
  // A line without its end can be continued by the next write, so the receipt has to end with one.
  return stream[receipt.bytes - 1] === 0x0a && digestStreamBytes(stream.subarray(0, receipt.bytes)) === receipt.sha256 ? "prefix" : "none";
}
