/**
 * @module core/history/drift-scan
 *
 * Implements append-only history and replay behavior for Drift Scan.
 */
import {
  HISTORY_HASH_ALGORITHMS,
  resolveHistoryHashAlgorithm,
  type HistoryHashAlgorithm,
} from "./digest.js";
import type { Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { mayWriteCaches } from "../store/cache-write-scope.js";
import { getHistoryPath } from "../store/paths.js";
import { isFileMissingError, writeFileAtomic } from "../fs/fs-utils.js";
import {
  CURRENT_HISTORY_ITEM_HASH_VERSION,
  SUPPORTED_HISTORY_ITEM_HASH_VERSIONS,
  hasNewerRecordSealFormat,
  hashDocumentVerificationCandidates,
  type HistoryItemHashVersion,
} from "./history.js";
import { continueHistoryChain, verifyHistoryChainWithVersion, type HistoryChainVerification } from "./replay.js";
import {
  findHistoryIdentityDiscontinuities,
  type HistoryIdentityDiscontinuity,
} from "./identity.js";
import {
  getWorkspaceHistoryPath,
  inspectWorkspaceHistoryState,
  WORKSPACE_HISTORY_ID,
} from "./workspace-history.js";
import {
  digestStreamBytes,
  matchHistoryVerificationReceipt,
  type HistoryVerificationReceipt,
  HistoryVerificationReceipts,
} from "./verification-receipts.js";
import type { HistoryEntry, ItemDocument, ItemMetadata } from "../../types/index.js";

/** Documents the drift scan result payload exchanged by command, SDK, and package integrations. */
export interface DriftScanResult {
  /** Repeated genesis ordinals and observed sequence, keyed by affected item. */
  identityDiscontinuities?: Array<
    HistoryIdentityDiscontinuity & { item_id: string }
  >;
  /** Value that configures or reports missing streams for this contract. */
  missingStreams: string[];
  /** Value that configures or reports unreadable streams for this contract. */
  unreadableStreams: string[];
  /** Value that configures or reports hash mismatches for this contract. */
  hashMismatches: string[];
  /** Value that configures or reports chain mismatches for this contract. */
  chainMismatches: string[];
  /** Streams written with a hash capability newer than this runtime understands. */
  versionSkews: string[];
  /** Value that configures or reports drifted items for this contract. */
  driftedItems: string[];
  /** Governed singleton files whose JSON differs from workspace-history replay. */
  workspaceStateMismatches: string[];
  /** Governed singleton files absent from disk. */
  workspaceStateMissing: string[];
  /** Governed singleton files unreadable as safe workspace-local JSON. */
  workspaceStateUnreadable: string[];
}

const READABLE_HISTORY_HASH_ALGORITHMS = new Set<string | undefined>([undefined, ...HISTORY_HASH_ALGORITHMS]);
// 13: a complete seal in a newer record format now counts as version skew (pm-3os5p6).
const DRIFT_CACHE_VERSION = 13;
const DRIFT_CACHE_FILENAME = "history-drift-cache.json";

/** Controls how cached history stream verification is trusted when the file stat tuple still matches a previous scan. */
export type DriftCacheHitVerification = "content_hash" | "metadata";

/** Documents the history drift scan options shared by health, validate, and repair callers. */
export interface DriftScanOptions {
  /** Value that configures or reports cache hit verification for this contract. */
  cacheHitVerification?: DriftCacheHitVerification;
}

interface DriftCacheEntry {
  mtime_ms: number;
  ctime_ms: number;
  size: number;
  content_hash: string;
  latest_after_hash: string;
  chain_ok: boolean;
  version_skew?: boolean;
  latest_hash_comparable: boolean;
  item_hash_version: HistoryItemHashVersion;
  hash_algorithm?: HistoryHashAlgorithm;
}

interface DriftCacheEnvelope {
  version: number;
  history_item_hash_version: HistoryItemHashVersion;
  entries: Record<string, DriftCacheEntry>;
}

function getDriftCachePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime", DRIFT_CACHE_FILENAME);
}

/** Discard unreadable or stale cache envelopes, including prior verification semantics. */
async function loadDriftCache(
  pmRoot: string,
): Promise<DriftCacheEnvelope | null> {
  try {
    const raw = await fs.readFile(getDriftCachePath(pmRoot), "utf8");
    const parsed = JSON.parse(raw) as DriftCacheEnvelope;
    if (
      parsed.version !== DRIFT_CACHE_VERSION ||
      parsed.history_item_hash_version !== CURRENT_HISTORY_ITEM_HASH_VERSION ||
      typeof parsed.entries !== "object" ||
      parsed.entries === null ||
      Object.values(parsed.entries).some(
        (entry) =>
          typeof entry.chain_ok !== "boolean" ||
          typeof entry.latest_hash_comparable !== "boolean" ||
          !READABLE_HISTORY_HASH_ALGORITHMS.has(entry.hash_algorithm) ||
          (!(
            SUPPORTED_HISTORY_ITEM_HASH_VERSIONS as readonly number[]
          ).includes(entry.item_hash_version) &&
            entry.version_skew !== true) ||
          (entry.chain_ok &&
            entry.version_skew !== true &&
            (
              SUPPORTED_HISTORY_ITEM_HASH_VERSIONS as readonly number[]
            ).includes(entry.item_hash_version) &&
            !entry.latest_hash_comparable),
      )
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

interface StreamVerification {
  identityDiscontinuities: HistoryIdentityDiscontinuity[];
  latestAfterHash: string;
  chainOk: boolean;
  versionSkew: boolean;
  latestHashComparable: boolean;
  contentHash: string;
  itemHashVersion: HistoryItemHashVersion;
  hashAlgorithm?: HistoryHashAlgorithm;
  /** Whether any part of the stream was replayed, because no receipt covers all of it. */
  isReplayed?: boolean;
}

interface DriftScanAccumulator {
  identityDiscontinuities?: Array<
    HistoryIdentityDiscontinuity & { item_id: string }
  >;
  missingStreams: string[];
  unreadableStreams: string[];
  hashMismatches: string[];
  chainMismatches: string[];
  versionSkews: string[];
  workspaceStateMismatches: string[];
  workspaceStateMissing: string[];
  workspaceStateUnreadable: string[];
}

interface DriftScanCacheState {
  previousEntries: Record<string, DriftCacheEntry>;
  nextEntries: Record<string, DriftCacheEntry>;
  verifyCacheHitByContent: boolean;
  receipts: HistoryVerificationReceipts;
}

/** Allocate independent finding collections for one corpus or strict item scan. */
function createDriftScanAccumulator(): DriftScanAccumulator {
  return {
    missingStreams: [],
    unreadableStreams: [],
    hashMismatches: [],
    chainMismatches: [],
    versionSkews: [],
    workspaceStateMismatches: [],
    workspaceStateMissing: [],
    workspaceStateUnreadable: [],
  };
}

/** Deduplicate affected identities while retaining every item and workspace finding. */
function buildDriftScanResult(accumulator: DriftScanAccumulator): DriftScanResult {
  const driftedItems = [
    ...new Set([
      ...accumulator.missingStreams,
      ...accumulator.unreadableStreams,
      ...accumulator.hashMismatches,
      ...accumulator.chainMismatches,
      ...accumulator.versionSkews,
      ...(accumulator.workspaceStateMismatches.length > 0 ||
      accumulator.workspaceStateMissing.length > 0 ||
      accumulator.workspaceStateUnreadable.length > 0
        ? [WORKSPACE_HISTORY_ID]
        : []),
    ]),
  ].sort((a, b) => a.localeCompare(b));
  return { ...accumulator, driftedItems };
}

/** Verify the optional workspace stream, record its declared digest algorithm in the cache, and accumulate integrity failures. Returns whether cached evidence changed. */
async function scanWorkspaceHistory(
  pmRoot: string,
  cache: DriftScanCacheState,
  accumulator: DriftScanAccumulator,
): Promise<boolean> {
  const historyPath = getWorkspaceHistoryPath(pmRoot);
  let stat: Stats;
  try {
    stat = await fs.stat(historyPath);
  } catch (error: unknown) {
    if (isFileMissingError(error)) return false;
    accumulator.unreadableStreams.push(WORKSPACE_HISTORY_ID);
    return false;
  }
  const missingCount = accumulator.missingStreams.length;
  const resolved = await resolveStreamVerification({
    itemId: WORKSPACE_HISTORY_ID,
    historyPath,
    stat,
    cached: cache.previousEntries[WORKSPACE_HISTORY_ID],
    verifyCacheHitByContent: cache.verifyCacheHitByContent,
    accumulator,
    receipts: cache.receipts,
  });
  if (!resolved.verification) {
    accumulator.missingStreams.splice(missingCount);
    return resolved.cacheDirty;
  }
  if (resolved.verification.versionSkew) {
    accumulator.versionSkews.push(WORKSPACE_HISTORY_ID);
  }
  if (!resolved.verification.chainOk) {
    accumulator.chainMismatches.push(WORKSPACE_HISTORY_ID);
  }
  cache.nextEntries[WORKSPACE_HISTORY_ID] = {
    mtime_ms: stat.mtimeMs,
    ctime_ms: stat.ctimeMs,
    size: stat.size,
    content_hash: resolved.verification.contentHash,
    latest_after_hash: resolved.verification.latestAfterHash,
    chain_ok: resolved.verification.chainOk,
    version_skew: resolved.verification.versionSkew,
    latest_hash_comparable: resolved.verification.latestHashComparable,
    item_hash_version: resolved.verification.itemHashVersion,
    hash_algorithm: resolved.verification.hashAlgorithm,
  };
  return resolved.cacheDirty;
}

/** Detect unsupported digest labels or canonicalization epochs before comparing anchors. */
function hasUnsupportedHistoryCapability(entry: HistoryEntry): boolean {
  return !READABLE_HISTORY_HASH_ALGORITHMS.has(entry.hash_algorithm) ||
    (entry.item_hash_version !== undefined &&
      !(SUPPORTED_HISTORY_ITEM_HASH_VERSIONS as readonly number[]).includes(entry.item_hash_version)) ||
    // A complete seal in a newer record format is unreadable here, not a mismatch (pm-3os5p6).
    hasNewerRecordSealFormat(entry);
}

/** The verdict a receipt of a whole stream stands for. Only a stream without any finding gets one. */
function verificationOfReceipt(receipt: HistoryVerificationReceipt): StreamVerification {
  return {
    identityDiscontinuities: [],
    latestAfterHash: receipt.after_hash,
    chainOk: true,
    versionSkew: false,
    latestHashComparable: true,
    contentHash: receipt.sha256,
    itemHashVersion: receipt.item_hash_version,
    hashAlgorithm: receipt.hash_algorithm,
  };
}

/** Keep a receipt for a stream that verified without any finding. */
function receiptOfVerification(verification: StreamVerification, bytes: number): HistoryVerificationReceipt | undefined {
  const { chainOk, versionSkew, latestHashComparable, contentHash, latestAfterHash, itemHashVersion, hashAlgorithm } = verification;
  if (!chainOk || versionSkew || !latestHashComparable || hashAlgorithm === undefined) return undefined;
  return { bytes, sha256: contentHash, after_hash: latestAfterHash, item_hash_version: itemHashVersion, hash_algorithm: hashAlgorithm };
}

/** The lines of a stream that hold a record. */
const recordLines = (raw: string): string[] => raw.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);

/** Parse the entries of a stream. Each of them has to record a result. */
function parseStreamEntries(raw: string): HistoryEntry[] {
  return recordLines(raw).map((line) => {
    const entry = JSON.parse(line) as HistoryEntry;
    if (typeof entry.after_hash !== "string" || entry.after_hash.trim().length === 0) throw new Error("missing after_hash");
    return entry;
  });
}

/**
 * Read one history stream and verify its hash chain. Every byte is read and digested. Bytes a receipt covers are not
 * replayed again, and every other stream is verified in full. Returns null for an empty/missing stream (caller records
 * it as a missing stream).
 */
async function verifyHistoryStream(
  historyPath: string,
  stream: string,
  receipts: HistoryVerificationReceipts,
): Promise<StreamVerification | null> {
  const bytes = await fs.readFile(historyPath);
  const contentHash = digestStreamBytes(bytes);
  const receipt = await receipts.get(stream);
  const covered = matchHistoryVerificationReceipt(receipt, bytes, contentHash);
  if (covered === "all") return verificationOfReceipt(receipt!);
  const entries = parseStreamEntries(bytes.toString("utf8"));
  if (entries.length === 0) return null;
  const chain = covered === "prefix"
    ? continueHistoryChain(entries, { entries: recordLines(bytes.toString("utf8", 0, receipt!.bytes)).length, item_hash_version: receipt!.item_hash_version })
    : verifyHistoryChainWithVersion(entries);
  const verification = { ...describeVerifiedEntries(entries, chain), contentHash, isReplayed: true };
  const next = receiptOfVerification(verification, bytes.length);
  if (next !== undefined) await receipts.set(stream, next);
  return verification;
}

/** Say what a verified chain proves about the current item: its newest hash, and whether this build can compare it. */
function describeVerifiedEntries(entries: HistoryEntry[], verification: HistoryChainVerification): Omit<StreamVerification, "contentHash"> {
  const versionSkew = entries.some(hasUnsupportedHistoryCapability);
  const latestEntry = entries[entries.length - 1];
  const algorithmSupported = READABLE_HISTORY_HASH_ALGORITHMS.has(latestEntry.hash_algorithm);
  const latestExplicitVersion = latestEntry.item_hash_version;
  const latestExplicitVersionSupported =
    latestExplicitVersion !== undefined &&
    (SUPPORTED_HISTORY_ITEM_HASH_VERSIONS as readonly number[]).includes(
      latestExplicitVersion,
    );
  const latestHashVersion = latestExplicitVersionSupported
    ? (latestExplicitVersion as HistoryItemHashVersion)
    : verification.item_hash_version;
  return {
    latestAfterHash: latestEntry.after_hash,
    hashAlgorithm: algorithmSupported
      ? resolveHistoryHashAlgorithm(latestEntry.hash_algorithm)
      : undefined,
    identityDiscontinuities: findHistoryIdentityDiscontinuities(entries),
    chainOk: verification.ok,
    versionSkew,
    latestHashComparable:
      algorithmSupported &&
      latestHashVersion !== undefined &&
      (!versionSkew ||
        latestExplicitVersionSupported ||
        latestExplicitVersion === undefined),
    itemHashVersion: latestHashVersion ?? CURRENT_HISTORY_ITEM_HASH_VERSION,
  };
}

function cacheMetadataMatches(
  cached: DriftCacheEntry | undefined,
  stat: Stats,
): boolean {
  return (
    cached !== undefined &&
    cached.mtime_ms === stat.mtimeMs &&
    cached.ctime_ms === stat.ctimeMs &&
    cached.size === stat.size
  );
}

async function loadFreshStreamVerification(
  itemId: string,
  historyPath: string,
  accumulator: DriftScanAccumulator,
  receipts: HistoryVerificationReceipts,
): Promise<StreamVerification | null> {
  try {
    const loaded = await verifyHistoryStream(historyPath, itemId, receipts);
    if (!loaded) {
      accumulator.missingStreams.push(itemId);
      return null;
    }
    return loaded;
  } catch {
    accumulator.unreadableStreams.push(itemId);
    return null;
  }
}

/** Compare all verification semantics before reusing a persisted cache receipt. */
function matchesCachedVerification(
  verification: StreamVerification | null,
  cached: DriftCacheEntry,
): boolean {
  return verification !== null &&
    verification.contentHash === cached.content_hash &&
    verification.latestAfterHash === cached.latest_after_hash &&
    verification.chainOk === cached.chain_ok &&
    verification.versionSkew === (cached.version_skew === true) &&
    verification.latestHashComparable === cached.latest_hash_comparable &&
    verification.itemHashVersion === cached.item_hash_version &&
    verification.hashAlgorithm === cached.hash_algorithm;
}

/** Reverify invalid streams and content-sensitive cache hits; reuse only compatible healthy evidence. */
async function resolveStreamVerification(params: {
  itemId: string;
  historyPath: string;
  stat: Stats;
  cached: DriftCacheEntry | undefined;
  verifyCacheHitByContent: boolean;
  accumulator: DriftScanAccumulator;
  receipts: HistoryVerificationReceipts;
}): Promise<{ verification: StreamVerification | null; cacheDirty: boolean }> {
  const cachedContentHash =
    typeof params.cached?.content_hash === "string" &&
    params.cached.content_hash.length > 0
      ? params.cached.content_hash
      : undefined;
  const canUseCache =
    cacheMetadataMatches(params.cached, params.stat) &&
    cachedContentHash !== undefined;
  if (!canUseCache || !params.cached || !params.cached.chain_ok) {
    return {
      verification: await loadFreshStreamVerification(
        params.itemId,
        params.historyPath,
        params.accumulator,
        params.receipts,
      ),
      cacheDirty: true,
    };
  }
  if (params.verifyCacheHitByContent) {
    const verification = await loadFreshStreamVerification(
      params.itemId,
      params.historyPath,
      params.accumulator,
      params.receipts,
    );
    return {
      verification,
      cacheDirty: !matchesCachedVerification(verification, params.cached),
    };
  }
  return {
    verification: {
      identityDiscontinuities: [],
      latestAfterHash: params.cached.latest_after_hash,
      chainOk: params.cached.chain_ok,
      versionSkew: params.cached.version_skew === true,
      latestHashComparable:
        params.cached.latest_hash_comparable &&
        (SUPPORTED_HISTORY_ITEM_HASH_VERSIONS as readonly number[]).includes(
          params.cached.item_hash_version,
        ),
      contentHash: cachedContentHash,
      itemHashVersion: params.cached.item_hash_version,
      hashAlgorithm: params.cached.hash_algorithm,
    },
    cacheDirty: false,
  };
}

/** Scan one item stream and return whether its cache entry needs persistence. */
async function scanItemHistory(
  pmRoot: string,
  item: ItemMetadata & { body: string },
  cache: DriftScanCacheState,
  accumulator: DriftScanAccumulator,
): Promise<boolean> {
  let historyPath: string;
  let stat: Stats;
  try {
    historyPath = getHistoryPath(pmRoot, item.id);
    stat = await fs.stat(historyPath);
  } catch (error: unknown) {
    (isFileMissingError(error)
      ? accumulator.missingStreams
      : accumulator.unreadableStreams
    ).push(item.id);
    return false;
  }
  const resolved = await resolveStreamVerification({
    itemId: item.id,
    historyPath,
    stat,
    cached: cache.previousEntries[item.id],
    verifyCacheHitByContent: cache.verifyCacheHitByContent,
    accumulator,
    receipts: cache.receipts,
  });
  if (!resolved.verification) return resolved.cacheDirty;
  if (resolved.verification.identityDiscontinuities.length > 0) {
    (accumulator.identityDiscontinuities ??= []).push(
      ...resolved.verification.identityDiscontinuities.map((finding) => ({
        ...finding,
        item_id: item.id,
      })),
    );
  }
  if (resolved.verification.versionSkew) {
    accumulator.versionSkews.push(item.id);
  }
  if (!resolved.verification.chainOk) {
    accumulator.chainMismatches.push(item.id);
  }
  cache.nextEntries[item.id] = {
    mtime_ms: stat.mtimeMs,
    ctime_ms: stat.ctimeMs,
    size: stat.size,
    content_hash: resolved.verification.contentHash,
    latest_after_hash: resolved.verification.latestAfterHash,
    chain_ok: resolved.verification.chainOk,
    version_skew: resolved.verification.versionSkew,
    latest_hash_comparable: resolved.verification.latestHashComparable,
    item_hash_version: resolved.verification.itemHashVersion,
    hash_algorithm: resolved.verification.hashAlgorithm,
  };
  if (resolved.verification.latestHashComparable && !isNewestRecordOf(resolved.verification, splitItemDocument(item)))
    accumulator.hashMismatches.push(item.id);
  return resolved.cacheDirty;
}

/** The document of an item row that carries its text. */
function splitItemDocument({ body, ...metadata }: ItemMetadata & { body: string }): ItemDocument {
  return { metadata: metadata as ItemMetadata, body };
}

/** Whether the newest record of a stream stands for this document. */
function isNewestRecordOf(verification: StreamVerification, document: ItemDocument): boolean {
  return hashDocumentVerificationCandidates(document, verification.itemHashVersion, verification.hashAlgorithm).includes(verification.latestAfterHash);
}

/** What the receipts can say about the history of one item. */
export interface ItemHistoryProof {
  /** True only for a stream without any finding whose newest record is the given document. Anything else needs a full look. */
  isProven: boolean;
  /** Whether any part of the stream had to be replayed. */
  isReplayed: boolean;
}

/** Prove the history of one item with the receipts of earlier checks: each byte is read, and only what no receipt covers is replayed. */
export async function proveItemHistory(historyPath: string, document: ItemDocument, receipts: HistoryVerificationReceipts): Promise<ItemHistoryProof> {
  let isReplayed = false;
  try {
    const verification = await verifyHistoryStream(historyPath, path.basename(historyPath, ".jsonl"), receipts);
    if (verification === null) return { isProven: false, isReplayed };
    isReplayed = verification.isReplayed === true;
    const isClean = verification.chainOk && !verification.versionSkew && verification.latestHashComparable;
    return { isProven: isClean && isNewestRecordOf(verification, document), isReplayed };
  } catch {
    // A history nobody can read, or an item nobody can hash, such as one nested too deeply.
    return { isProven: false, isReplayed };
  }
}

/** Compare the verified workspace stream with every governed singleton file. */
async function scanWorkspaceStateAgreement(
  pmRoot: string,
  accumulator: DriftScanAccumulator,
): Promise<void> {
  if (
    accumulator.unreadableStreams.includes(WORKSPACE_HISTORY_ID) ||
    accumulator.chainMismatches.includes(WORKSPACE_HISTORY_ID) ||
    accumulator.versionSkews.includes(WORKSPACE_HISTORY_ID)
  )
    return;
  try {
    const agreement = await inspectWorkspaceHistoryState(pmRoot);
    accumulator.workspaceStateMismatches.push(
      ...agreement.mismatched_documents,
    );
    accumulator.workspaceStateMissing.push(...agreement.missing_documents);
    accumulator.workspaceStateUnreadable.push(
      ...agreement.unreadable_documents,
    );
  } catch {
    accumulator.unreadableStreams.push(WORKSPACE_HISTORY_ID);
  }
}

/** Strictly verify one item using the shared stream verifier without reading or writing the corpus cache or inspecting workspace histories and documents. */
export async function scanItemHistoryDrift(
  pmRoot: string,
  item: ItemMetadata & { body: string },
): Promise<DriftScanResult> {
  const accumulator = createDriftScanAccumulator();
  await scanItemHistory(pmRoot, item, { previousEntries: {}, nextEntries: {}, verifyCacheHitByContent: true, receipts: new HistoryVerificationReceipts() }, accumulator);
  return buildDriftScanResult(accumulator);
}

/**
 * Scan every item's history stream for drift (missing/unreadable streams, broken
 * hash chains, and item/history hash mismatches).
 *
 * Full chain re-verification of a large history tree is the dominant cost of
 * `pm health`. We cache the per-stream verification keyed by the history file's
 * mtime/ctime/size plus content hash. Strict callers read and digest every
 * stream again and replay what no verification receipt covers (pm-29ymfn);
 * latency-sensitive health checks can opt into trusting the stat tuple and
 * skip rereading unchanged streams.
 */
export async function scanHistoryDrift(
  pmRoot: string,
  items: Array<ItemMetadata & { body: string }>,
  options: DriftScanOptions = {},
): Promise<DriftScanResult> {
  const accumulator = createDriftScanAccumulator();

  const cache = await loadDriftCache(pmRoot);
  const previousEntries: Record<string, DriftCacheEntry> = cache?.entries ?? {};
  const nextEntries: Record<string, DriftCacheEntry> = {};
  let cacheDirty = false;
  // Metadata mode does not open a stat-matched stream, so unreadable-after-stat
  // failures are intentionally deferred to strict validate/history-repair scans.
  const verifyCacheHitByContent = options.cacheHitVerification !== "metadata";

  const cacheState: DriftScanCacheState = {
    previousEntries,
    nextEntries,
    verifyCacheHitByContent,
    receipts: new HistoryVerificationReceipts(pmRoot),
  };
  for (const item of items) {
    if (await scanItemHistory(pmRoot, item, cacheState, accumulator))
      cacheDirty = true;
  }
  const workspaceCacheDirty = await scanWorkspaceHistory(pmRoot, cacheState, accumulator);
  cacheDirty ||= workspaceCacheDirty;
  await scanWorkspaceStateAgreement(pmRoot, accumulator);
  await cacheState.receipts.store(new Set([...items.map(({ id }) => id), WORKSPACE_HISTORY_ID]));

  const isCacheStale = cacheDirty || Object.keys(previousEntries).length !== Object.keys(nextEntries).length;
  if (isCacheStale && mayWriteCaches()) {
    const cachePath = getDriftCachePath(pmRoot);
    try {
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      await writeFileAtomic(
        cachePath,
        JSON.stringify({
          version: DRIFT_CACHE_VERSION,
          history_item_hash_version: CURRENT_HISTORY_ITEM_HASH_VERSION,
          entries: nextEntries,
        }),
      );
    } catch {
      // Best-effort cache write: a failed persist must never fail a health scan.
    }
  }

  return buildDriftScanResult(accumulator);
}
