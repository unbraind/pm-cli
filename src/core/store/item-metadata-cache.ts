/**
 * @module core/store/item-metadata-cache
 *
 * Reads and writes tracker storage with format-aware helpers for the item metadata cache.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  getActiveExtensionRegistrations,
  hasActiveOnReadHooks,
  runActiveOnReadHooks,
} from "../extensions/index.js";
import { collectRegisteredItemFieldNames } from "../extensions/item-fields.js";
import { isSupportedItemFormat, parseItemDocument, withResolvedItemSchema, type ItemDocumentFormatOptions } from "../item/item-format.js";
import { ITEM_FILE_KEYS, isStoredUnderItemFileKey } from "../schema/runtime-schema.js";
import { evictOldestMemoEntries } from "../shared/memo.js";
import { ownCopy } from "../shared/own-copy.js";
import { decodeUtf8File, isFileMissingError, writeFileAtomic } from "../fs/fs-utils.js";
import { acquireLock } from "../lock/lock.js";
import { hasUnpublishedItems, mayWriteCaches, noteUnpublishedItems, runWithoutCacheWrites } from "./cache-write-scope.js";
import { ITEM_FILE_EXTENSIONS, getItemFormatFromPath } from "./paths.js";
import {
  carryItemMetadataQueryIndex,
  rebuildItemMetadataQueryIndex,
  removeItemMetadataQueryIndex,
  updateItemMetadataQueryIndex,
} from "./item-metadata-query-index.js";
import type {
  ItemDocument,
  ItemFormat,
  ItemMetadata,
  RuntimeSchemaSettings,
} from "../../types/index.js";

// 9: status resolution follows the last declaration to a fixpoint and resolves workflow roles, so entries resolved by
// the earlier rule are rebuilt (pm-bivcrl). 10: an item file that is not UTF-8 is unreadable, and an earlier release may
// have kept one with replacement characters (pm-hz2o6h).
const CACHE_VERSION = 10;
/** Minimum item count at which derived-index mutations use cross-process locking. */
export const DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS = 500;
const DERIVED_INDEX_LOCK_ID = "metadata-derived-index";
const CACHE_FILENAME = "metadata-cache.json";
const BODY_CACHE_FILENAME = "metadata-cache-bodies.json";
const COLLECTIONS_CACHE_FILENAME = "metadata-cache-collections.json";
const DELTA_CACHE_FILENAME = "metadata-cache-delta.json";
const MANIFEST_CACHE_FILENAME = "metadata-cache-manifest.json";
const MAX_CACHE_CONTEXTS = 4;

/** Heavy "collection" item-metadata fields. These arrays dominate the on-disk cache (e.g. a single item's comment thread can be hundreds of KB) yet the hot list path (`pm list`, stats, deps, activity, calendar, close) never reads them. They are stored in a separate collections cache that is parsed only when a caller opts in (`includeCollections`), keeping the always-loaded light cache an order of magnitude smaller and its JSON.parse correspondingly cheaper. */
export const HEAVY_METADATA_KEYS = [
  "comments",
  "notes",
  "learnings",
  "files",
  "tests",
  "test_runs",
  "docs",
] as const;

function resolveActiveExtensionFieldNames(): readonly string[] {
  return collectRegisteredItemFieldNames(getActiveExtensionRegistrations());
}

interface StatSignature {
  mtime_ms: number;
  ctime_ms: number;
  size: number;
}

/** One file in one tier of the cache. */
interface CachedRow extends StatSignature {
  /** SHA-256 of the bytes the row was parsed from; absent after a write of pm, and for an item in a format only a newer pm supports. */
  content_hash?: string;
}

interface CachedEntry extends CachedRow {
  metadata: ItemMetadata;
  body_length: number;
}

interface CachedBody extends CachedRow {
  body: string;
}

interface CachedCollections extends CachedRow {
  collections: Record<string, unknown>;
}

interface DirectorySignature extends StatSignature {
  exists: boolean;
}

type DirectorySignatures = Record<string, DirectorySignature>;

/** Controls whether derived-index writers may skip the cross-process lock below the scale threshold. */
export interface ItemMetadataDerivedIndexLockOptions {
  /** Require serialization even when the derived index is absent or contains fewer than the normal locking threshold. */
  required?: boolean;
}

interface CacheEnvelope {
  version: number;
  context_fingerprint: string;
  source_cursor: string;
  directory_signatures: DirectorySignatures;
  entries: Record<string, CachedEntry>;
}

interface BodyCacheEnvelope {
  version: number;
  context_fingerprint: string;
  source_cursor: string;
  bodies: Record<string, CachedBody>;
}

interface CollectionsCacheEnvelope {
  version: number;
  context_fingerprint: string;
  source_cursor: string;
  collections: Record<string, CachedCollections>;
}

interface DerivedIndexDeltaChange {
  entry: CachedEntry | null;
  body: CachedBody | null;
  collections: CachedCollections | null;
}

interface DerivedIndexDeltaEnvelope {
  version: number;
  context_fingerprint: string;
  base_source_cursor: string;
  source_cursor: string;
  directory_signatures: DirectorySignatures;
  changes: Record<string, DerivedIndexDeltaChange>;
}

interface DerivedIndexManifest {
  version: number;
  context_fingerprint: string;
  source_cursor: string;
  entry_count: number;
  directory_signatures: DirectorySignatures;
  /** Whether the published query index holds every item's linked files: a light read, which never loads them, publishes false. */
  linked_files_indexed?: boolean;
}

/** Split parsed item-metadata into the light scalar/small fields (everything except the heavy collection arrays) and the heavy collection fields. Only keys that are actually present are moved, so an item without comments stays without comments in both tiers. */
function splitHeavyMetadata(metadata: ItemMetadata): {
  light: ItemMetadata;
  heavy: Record<string, unknown>;
} {
  const light = { ...metadata } as Record<string, unknown>;
  const heavy: Record<string, unknown> = {};
  for (const key of HEAVY_METADATA_KEYS) {
    if (key in light) {
      heavy[key] = light[key];
      delete light[key];
    }
  }
  return { light: light as ItemMetadata, heavy };
}

/** Recombine light metadata with cached heavy collection fields. Key order differs from the on-disk document, but every downstream hash/serialization canonicalizes and sorts keys (`stableStringify`), so the merged record is byte-identical once hashed. */
function mergeHeavyMetadata(
  light: ItemMetadata,
  heavy: Record<string, unknown> | undefined,
): ItemMetadata {
  if (!heavy || Object.keys(heavy).length === 0) {
    return light;
  }
  return { ...light, ...heavy } as ItemMetadata;
}

/** Documents the cached document candidate payload exchanged by command, SDK, and package integrations. */
export interface CachedDocumentCandidate {
  /** Value that configures or reports metadata for this contract. */
  metadata: ItemMetadata;
  /** Value that configures or reports body for this contract. */
  body?: string;
  /** Value that configures or reports item format for this contract. */
  item_format: ItemFormat;
  /** Filesystem path used for item resolution. */
  item_path: string;
  /** SHA-256 of the file bytes every part of the document was parsed from, where the index knows that; see {@link digestItemFile}. */
  content_hash?: string;
}

/** Digest of the bytes of an item file, as the index keeps it. */
export function digestItemFile(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The bytes all these rows were parsed from, or undefined when one does not say or names others. The tiers are kept apart, so one can be older. */
function commonContentHash(...rows: Array<CachedRow | undefined>): string | undefined {
  const known = new Set(rows.filter((row) => row !== undefined).map((row) => row.content_hash));
  return known.size === 1 ? [...known][0] : undefined;
}

function computeContextFingerprint(
  preferredFormat: ItemFormat | undefined,
  typeToFolder: Record<string, string>,
  schema: RuntimeSchemaSettings | undefined,
  extensionFieldNames: readonly string[],
): string {
  const hash = createHash("sha256");
  // A read without a format prefers toon, so it shares the index of one that names it.
  hash.update(`format:${preferredFormat ?? "toon"}`);
  // Each row names the bytes it was read from. An index of an older pm stays beside this one under its own name.
  hash.update("|rows:content_hash");
  const sortedTypes = Object.entries(typeToFolder)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, folder]) => `${type}=${folder}`)
    .join(",");
  hash.update(`|types:${sortedTypes}`);
  if (schema) {
    hash.update(`|schema:${JSON.stringify(schema)}`);
    // Before the older layouts kept these names, a strict schema refused such an item, and its index left it out. A field
    // declared under one of them converted the value.
    const isAffected = schema.unknown_field_policy === "reject" || schema.fields?.some(isStoredUnderItemFileKey) === true;
    if (isAffected) hash.update(`|older_layouts:${ITEM_FILE_KEYS.join(",")}`);
  }
  if (extensionFieldNames.length > 0) {
    hash.update(`|extension_fields:${extensionFieldNames.join(",")}`);
  }
  return hash.digest("hex").slice(0, 16);
}

function getCachePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime", CACHE_FILENAME);
}

function getBodyCachePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime", BODY_CACHE_FILENAME);
}

function getCollectionsCachePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime", COLLECTIONS_CACHE_FILENAME);
}

function getDeltaCachePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime", DELTA_CACHE_FILENAME);
}

function getManifestCachePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime", MANIFEST_CACHE_FILENAME);
}

function getContextCachePath(
  cachePath: string,
  contextFingerprint: string,
): string {
  const extension = path.extname(cachePath);
  return `${cachePath.slice(0, -extension.length)}.${contextFingerprint}${extension}`;
}

interface MemoizedEnvelope {
  signature: StatSignature;
  envelope:
    | CacheEnvelope
    | BodyCacheEnvelope
    | CollectionsCacheEnvelope
    | DerivedIndexDeltaEnvelope
    | DerivedIndexManifest
    | null;
}

/**
 * In-process memo of parsed cache envelopes keyed by cache file path and validated
 * against the file's stat signature on every load. Commands that scan the corpus more
 * than once per invocation (`pm next`, `pm context`) and long-lived in-process hosts
 * (the MCP server) would otherwise re-read and re-parse multi-megabyte JSON on every
 * scan. Envelopes handed out from the memo are shared, so this module treats them as
 * read-only: every listing returns copies, {@link listSharedDocumentCandidates} is
 * for reads of pm that copy what they return themselves, and the write path always
 * goes through `mutateItem` on a `structuredClone`d document parsed fresh from the
 * item file.
 *
 * The cap bounds memory when one long-lived process serves many project roots
 * (3 envelopes per root). Hits re-insert their entry so Map insertion order tracks
 * recency, making the half-eviction drop the least-recently-used roots.
 */
const ENVELOPE_MEMO_MAX_ENTRIES = 24;
const envelopeMemo = new Map<string, MemoizedEnvelope>();
const projectedBaseCursor = new WeakMap<object, string>();

function baseCursorFor(
  envelope: CacheEnvelope | BodyCacheEnvelope | CollectionsCacheEnvelope,
): string {
  return projectedBaseCursor.get(envelope) ?? envelope.source_cursor;
}

function applyMetadataDelta(
  envelope: CacheEnvelope,
  delta: DerivedIndexDeltaEnvelope,
): void {
  const baseCursor = baseCursorFor(envelope);
  if (
    delta.base_source_cursor !== baseCursor ||
    envelope.source_cursor === delta.source_cursor
  ) {
    return;
  }
  projectedBaseCursor.set(envelope, baseCursor);
  for (const [relativePath, change] of Object.entries(delta.changes)) {
    if (change.entry) envelope.entries[relativePath] = change.entry;
    else delete envelope.entries[relativePath];
  }
  envelope.directory_signatures = delta.directory_signatures;
  envelope.source_cursor = delta.source_cursor;
}

function applyBodyDelta(
  envelope: BodyCacheEnvelope | null,
  delta: DerivedIndexDeltaEnvelope,
): void {
  if (!envelope) return;
  const baseCursor = baseCursorFor(envelope);
  if (
    delta.base_source_cursor !== baseCursor ||
    envelope.source_cursor === delta.source_cursor
  ) {
    return;
  }
  projectedBaseCursor.set(envelope, baseCursor);
  for (const [relativePath, change] of Object.entries(delta.changes)) {
    if (change.body) envelope.bodies[relativePath] = change.body;
    else delete envelope.bodies[relativePath];
  }
  envelope.source_cursor = delta.source_cursor;
}

function applyCollectionsDelta(
  envelope: CollectionsCacheEnvelope | null,
  delta: DerivedIndexDeltaEnvelope,
): void {
  if (!envelope) return;
  const baseCursor = baseCursorFor(envelope);
  if (
    delta.base_source_cursor !== baseCursor ||
    envelope.source_cursor === delta.source_cursor
  ) {
    return;
  }
  projectedBaseCursor.set(envelope, baseCursor);
  for (const [relativePath, change] of Object.entries(delta.changes)) {
    if (change.collections)
      envelope.collections[relativePath] = change.collections;
    else delete envelope.collections[relativePath];
  }
  envelope.source_cursor = delta.source_cursor;
}

function applyDerivedIndexDelta(
  metadata: CacheEnvelope | null,
  bodies: BodyCacheEnvelope | null,
  collections: CollectionsCacheEnvelope | null,
  delta: DerivedIndexDeltaEnvelope | null,
): void {
  if (
    !metadata ||
    !delta ||
    metadata.context_fingerprint !== delta.context_fingerprint
  ) {
    return;
  }
  applyMetadataDelta(metadata, delta);
  applyBodyDelta(bodies, delta);
  applyCollectionsDelta(collections, delta);
}

function memoizeEnvelope(cachePath: string, entry: MemoizedEnvelope): void {
  if (
    envelopeMemo.size >= ENVELOPE_MEMO_MAX_ENTRIES &&
    !envelopeMemo.has(cachePath)
  ) {
    evictOldestMemoEntries(envelopeMemo);
  }
  envelopeMemo.set(cachePath, entry);
}

async function loadEnvelopeMemoized<T extends MemoizedEnvelope["envelope"]>(
  cachePath: string,
  parse: (raw: string) => T,
): Promise<T> {
  let stat;
  try {
    stat = await fs.stat(cachePath);
  } catch {
    envelopeMemo.delete(cachePath);
    return null as T;
  }
  const memoized = envelopeMemo.get(cachePath);
  if (
    memoized &&
    statMatches(memoized.signature, stat.mtimeMs, stat.ctimeMs, stat.size)
  ) {
    // Re-insert on hit so insertion order tracks recency for the LRU half-eviction.
    envelopeMemo.delete(cachePath);
    envelopeMemo.set(cachePath, memoized);
    return memoized.envelope as T;
  }
  let envelope: T;
  try {
    envelope = parse(await fs.readFile(cachePath, "utf8"));
  } catch {
    envelope = null as T;
  }
  memoizeEnvelope(cachePath, {
    signature: {
      mtime_ms: stat.mtimeMs,
      ctime_ms: stat.ctimeMs,
      size: stat.size,
    },
    envelope,
  });
  return envelope;
}

/**
 * Drop memoized envelopes. Exposed for tests; production invalidation is stat-driven
 * plus the explicit delete in {@link persistCache} after a rewrite.
 */
export function clearItemMetadataEnvelopeMemo(): void {
  envelopeMemo.clear();
}

async function loadCache(
  pmRoot: string,
  contextFingerprint?: string,
  diagnostics?: string[],
): Promise<CacheEnvelope | null> {
  const parse = (raw: string): CacheEnvelope | null => {
    const parsed = JSON.parse(raw) as CacheEnvelope;
    if (
      parsed.version !== CACHE_VERSION ||
      typeof parsed.source_cursor !== "string" ||
      typeof parsed.entries !== "object" ||
      parsed.entries === null
    ) {
      return null;
    }
    return parsed;
  };
  const cachePath = getCachePath(pmRoot);
  const active = await loadEnvelopeMemoized(cachePath, parse);
  if (
    !contextFingerprint ||
    active === null ||
    active.context_fingerprint === contextFingerprint
  ) {
    return active;
  }
  const retained = await loadEnvelopeMemoized(
    getContextCachePath(cachePath, contextFingerprint),
    parse,
  );
  if (retained === null) {
    appendWarning(
      diagnostics,
      `metadata_cache_context_changed:${active.context_fingerprint}->${contextFingerprint}`,
    );
  }
  return retained;
}

async function loadBodyCache(
  pmRoot: string,
  contextFingerprint?: string,
): Promise<BodyCacheEnvelope | null> {
  const parse = (raw: string): BodyCacheEnvelope | null => {
    const parsed = JSON.parse(raw) as BodyCacheEnvelope;
    if (
      parsed.version !== CACHE_VERSION ||
      typeof parsed.source_cursor !== "string" ||
      typeof parsed.bodies !== "object" ||
      parsed.bodies === null
    ) {
      return null;
    }
    return parsed;
  };
  const cachePath = getBodyCachePath(pmRoot);
  const active = await loadEnvelopeMemoized(cachePath, parse);
  return contextFingerprint &&
    active?.context_fingerprint !== contextFingerprint
    ? await loadEnvelopeMemoized(
        getContextCachePath(cachePath, contextFingerprint),
        parse,
      )
    : active;
}

async function loadCollectionsCache(
  pmRoot: string,
  contextFingerprint?: string,
): Promise<CollectionsCacheEnvelope | null> {
  const parse = (raw: string): CollectionsCacheEnvelope | null => {
    const parsed = JSON.parse(raw) as CollectionsCacheEnvelope;
    if (
      parsed.version !== CACHE_VERSION ||
      typeof parsed.source_cursor !== "string" ||
      typeof parsed.collections !== "object" ||
      parsed.collections === null
    ) {
      return null;
    }
    return parsed;
  };
  const cachePath = getCollectionsCachePath(pmRoot);
  const active = await loadEnvelopeMemoized(cachePath, parse);
  return contextFingerprint &&
    active?.context_fingerprint !== contextFingerprint
    ? await loadEnvelopeMemoized(
        getContextCachePath(cachePath, contextFingerprint),
        parse,
      )
    : active;
}

async function loadDerivedIndexDelta(pmRoot: string): Promise<{
  envelope: DerivedIndexDeltaEnvelope | null;
  invalid: boolean;
}> {
  const deltaPath = getDeltaCachePath(pmRoot);
  const envelope = await loadEnvelopeMemoized(deltaPath, (raw) => {
    const parsed = JSON.parse(raw) as DerivedIndexDeltaEnvelope;
    if (
      parsed.version !== CACHE_VERSION ||
      typeof parsed.base_source_cursor !== "string" ||
      typeof parsed.source_cursor !== "string" ||
      typeof parsed.directory_signatures !== "object" ||
      parsed.directory_signatures === null ||
      typeof parsed.changes !== "object" ||
      parsed.changes === null ||
      Object.values(parsed.changes as Record<string, unknown>).some((change) => typeof change !== "object" || change === null)
    ) {
      return null;
    }
    return parsed;
  });
  if (envelope) return { envelope, invalid: false };
  try {
    await fs.stat(deltaPath);
    return { envelope: null, invalid: true };
  } catch {
    return { envelope: null, invalid: false };
  }
}

async function loadDerivedIndexManifest(
  pmRoot: string,
): Promise<DerivedIndexManifest | null> {
  const manifestPath = getManifestCachePath(pmRoot);
  const manifest = await loadEnvelopeMemoized(manifestPath, (raw) => {
    const parsed = JSON.parse(raw) as DerivedIndexManifest;
    if (
      parsed.version !== CACHE_VERSION ||
      typeof parsed.context_fingerprint !== "string" ||
      typeof parsed.source_cursor !== "string" ||
      !Number.isInteger(parsed.entry_count) ||
      parsed.entry_count < 0 ||
      typeof parsed.directory_signatures !== "object" ||
      parsed.directory_signatures === null
    ) {
      return null;
    }
    return parsed;
  });
  if (manifest) return manifest;
  try {
    await fs.stat(manifestPath);
    await discardUnusableIndex(pmRoot);
  } catch {
    // Missing manifests are the normal pre-index and small-workspace state.
  }
  return null;
}

async function persistCache(
  cachePath: string,
  envelope:
    | CacheEnvelope
    | BodyCacheEnvelope
    | CollectionsCacheEnvelope
    | DerivedIndexDeltaEnvelope
    | DerivedIndexManifest,
): Promise<void> {
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  await writeFileAtomic(cachePath, JSON.stringify(envelope));
  // Repopulate the memo with the just-written envelope so the next read after a
  // write skips the cold re-read; fall back to plain invalidation when the fresh
  // stat signature cannot be captured.
  try {
    const stat = await fs.stat(cachePath);
    memoizeEnvelope(cachePath, {
      signature: {
        mtime_ms: stat.mtimeMs,
        ctime_ms: stat.ctimeMs,
        size: stat.size,
      },
      envelope,
    });
  } catch {
    envelopeMemo.delete(cachePath);
  }
  const pmRoot = path.dirname(path.dirname(cachePath));
  if (
    cachePath === getCachePath(pmRoot) ||
    cachePath === getBodyCachePath(pmRoot) ||
    cachePath === getCollectionsCachePath(pmRoot)
  ) {
    const contextPath = getContextCachePath(
      cachePath,
      envelope.context_fingerprint,
    );
    await writeFileAtomic(contextPath, JSON.stringify(envelope));
    try {
      const contextStat = await fs.stat(contextPath);
      memoizeEnvelope(contextPath, {
        signature: {
          mtime_ms: contextStat.mtimeMs,
          ctime_ms: contextStat.ctimeMs,
          size: contextStat.size,
        },
        envelope,
      });
    } catch {
      envelopeMemo.delete(contextPath);
    }
    const directory = path.dirname(cachePath);
    const extension = path.extname(cachePath);
    const stem = path.basename(cachePath, extension);
    const variants = (
      await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
    )
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name !== path.basename(cachePath) &&
          entry.name.startsWith(`${stem}.`) &&
          entry.name.endsWith(extension),
      )
      .map((entry) => path.join(directory, entry.name));
    if (variants.length > MAX_CACHE_CONTEXTS) {
      const byAge = (
        await Promise.all(
          variants.map(async (variantPath) => {
            try {
              return {
                path: variantPath,
                mtime: (await fs.stat(variantPath)).mtimeMs,
              };
            } catch {
              return null;
            }
          }),
        )
      ).filter(
        (entry): entry is { path: string; mtime: number } => entry !== null,
      );
      for (const stale of byAge
        .sort((left, right) => left.mtime - right.mtime)
        .slice(0, Math.max(0, byAge.length - MAX_CACHE_CONTEXTS))) {
        await fs.rm(stale.path, { force: true });
        envelopeMemo.delete(stale.path);
      }
    }
  }
}

/**
 * Decide whether a freshly parsed document candidate should replace the one
 * already recorded for the same item id when both an explicit-format file and a
 * fallback-format file exist (e.g. `pm-x.toon` and `pm-x.md`). An explicit
 * `preferredFormat` wins; otherwise `toon` wins over any non-toon format.
 *
 * This is a pure decision so the winner is fully deterministic regardless of the
 * order in which the concurrent per-file reads resolve — the inline call site
 * populates the map as each async read completes, so without a pure rule the
 * branch taken (and thus its coverage) would race. Keep this exported and
 * unit-tested across every format combination.
 */
export function shouldReplaceCachedDocumentCandidate(
  existingFormat: ItemFormat,
  candidateFormat: ItemFormat,
  preferredFormat: ItemFormat | undefined,
): boolean {
  if (preferredFormat) {
    return (
      candidateFormat === preferredFormat && existingFormat !== preferredFormat
    );
  }
  return candidateFormat === "toon" && existingFormat !== "toon";
}

/** Decide whether a scanned candidate should be recorded for its item id. An unseen id is always recorded; duplicate ids delegate to the deterministic cross-format preference rule. Keeping the short-circuit in this pure helper makes both outcomes testable without relying on filesystem enumeration or concurrent read completion order. */
export function shouldRecordCachedDocumentCandidate(
  existingFormat: ItemFormat | undefined,
  candidateFormat: ItemFormat,
  preferredFormat: ItemFormat | undefined,
): boolean {
  return (
    existingFormat === undefined ||
    shouldReplaceCachedDocumentCandidate(
      existingFormat,
      candidateFormat,
      preferredFormat,
    )
  );
}

function appendWarning(warnings: string[] | undefined, warning: string): void {
  if (warnings && !warnings.includes(warning)) {
    warnings.push(warning);
  }
}

function statMatches(
  signature: StatSignature,
  mtimeMs: number,
  ctimeMs: number,
  size: number,
): boolean {
  return (
    signature.mtime_ms === mtimeMs &&
    signature.ctime_ms === ctimeMs &&
    signature.size === size
  );
}

interface DocumentCacheMissState {
  metadata: boolean;
  body: boolean;
  collections: boolean;
}

interface DocumentCacheMutableState {
  newEntries: Record<string, CachedEntry>;
  newBodies: Record<string, CachedBody>;
  newCollections: Record<string, CachedCollections>;
  documentsById: Map<
    string,
    { candidate: CachedDocumentCandidate; itemFormat: ItemFormat }
  >;
  misses: DocumentCacheMissState;
}

interface DocumentCacheReadContext {
  pmRoot: string;
  preferredFormat: ItemFormat | undefined;
  warnings: string[] | undefined;
  /** The warnings of what the read leaves out; with one, its rows are not the whole tracker. */
  omissions: string[];
  /** The schema and the fields of extensions, resolved with the first file that has to be read. */
  itemSchema: () => ItemDocumentFormatOptions;
  includeBody: boolean;
  includeCollections: boolean;
  forceSourceRead: boolean;
  dispatchReadHooks: boolean;
  previousEntries: Record<string, CachedEntry>;
  previousBodies: Record<string, CachedBody>;
  previousCollections: Record<string, CachedCollections>;
  state: DocumentCacheMutableState;
}

interface CachedDocumentReadParts {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  itemFormat: ItemFormat;
  lightMetadata: ItemMetadata;
  heavyMetadata: Record<string, unknown> | undefined;
  bodyLength: number;
  body: string | undefined;
  /** The bytes the metadata was parsed from. */
  contentHash: string | undefined;
  /** The bytes every part of the document was parsed from. */
  documentHash: string | undefined;
}

async function readItemDirectoryFiles(
  pmRoot: string,
  folder: string,
  warnings: string[] | undefined,
): Promise<{ folder: string; dirPath: string; files: string[] }> {
  const dirPath = path.join(pmRoot, folder);
  try {
    const files = await fs.readdir(dirPath);
    return { folder, dirPath, files };
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      !isFileMissingError(error)
    ) {
      appendWarning(warnings, `item_list_directory_read_failed:${folder}`);
    }
    return { folder, dirPath, files: [] };
  }
}

async function readDirectorySignature(
  pmRoot: string,
  folder: string,
): Promise<[string, DirectorySignature]> {
  try {
    const stat = await fs.stat(path.join(pmRoot, folder));
    return [
      folder,
      {
        exists: true,
        mtime_ms: stat.mtimeMs,
        ctime_ms: stat.ctimeMs,
        size: stat.size,
      },
    ];
  } catch {
    return [folder, { exists: false, mtime_ms: 0, ctime_ms: 0, size: 0 }];
  }
}

async function readDirectorySignatures(
  pmRoot: string,
  folders: readonly string[],
): Promise<DirectorySignatures> {
  return Object.fromEntries(
    await Promise.all(
      folders.map(
        async (folder) => await readDirectorySignature(pmRoot, folder),
      ),
    ),
  );
}

function directorySignaturesMatch(
  left: DirectorySignatures | undefined,
  right: DirectorySignatures,
): boolean {
  if (!left || Object.keys(left).length !== Object.keys(right).length) {
    return false;
  }
  return Object.entries(right).every(([folder, signature]) => {
    const previous = left[folder];
    return (
      previous?.exists === signature.exists &&
      statMatches(
        previous,
        signature.mtime_ms,
        signature.ctime_ms,
        signature.size,
      )
    );
  });
}

function isItemDocumentFile(file: string): boolean {
  return ITEM_FILE_EXTENSIONS.some((ext) => file.toLowerCase().endsWith(ext));
}

function markDocumentCacheMisses(
  misses: DocumentCacheMissState,
  includeBody: boolean,
  includeCollections: boolean,
  metadataCached: boolean,
  bodyCached: boolean,
  collectionsCached: boolean,
): void {
  if (!metadataCached) {
    misses.metadata = true;
  }
  if (includeBody && !bodyCached) {
    misses.body = true;
  }
  if (includeCollections && !collectionsCached) {
    misses.collections = true;
  }
}

async function dispatchCachedDocumentReadHooks(
  filePath: string,
  warnings: string[] | undefined,
  dispatchReadHooks: boolean,
): Promise<void> {
  if (!dispatchReadHooks) {
    return;
  }
  for (const warning of await runActiveOnReadHooks({
    path: filePath,
    scope: "project",
  })) {
    appendWarning(warnings, warning);
  }
}

/** The rows of each cache tier that still describe this revision of a file. A tier a read does not ask for is empty. */
function findCurrentRows(relativePath: string, { mtimeMs, ctimeMs, size }: { mtimeMs: number; ctimeMs: number; size: number }, context: DocumentCacheReadContext): { entry?: CachedEntry; body?: CachedBody; collections?: CachedCollections } {
  const current = <Row extends StatSignature>(tier: Record<string, Row>): Row | undefined => {
    const row = tier[relativePath];
    return row !== undefined && statMatches(row, mtimeMs, ctimeMs, size) ? row : undefined;
  };
  if (context.forceSourceRead) return {};
  return { entry: current(context.previousEntries), body: current(context.previousBodies), collections: current(context.previousCollections) };
}

async function readCachedDocumentParts(
  filePath: string,
  relativePath: string,
  context: DocumentCacheReadContext,
): Promise<CachedDocumentReadParts> {
  const { mtimeMs, ctimeMs, size } = await fs.stat(filePath);
  const revision = { mtimeMs, ctimeMs, size, itemFormat: getItemFormatFromPath(filePath) as ItemFormat };

  await dispatchCachedDocumentReadHooks(
    filePath,
    context.warnings,
    context.dispatchReadHooks,
  );

  const { includeBody, includeCollections } = context;
  const { entry, body, collections } = findCurrentRows(relativePath, revision, context);
  if (entry !== undefined && (!includeBody || body !== undefined) && (!includeCollections || collections !== undefined)) {
    return {
      ...revision,
      lightMetadata: entry.metadata,
      heavyMetadata: collections?.collections,
      bodyLength: entry.body_length,
      body: body?.body,
      contentHash: entry.content_hash,
      documentHash: commonContentHash(entry, body, collections),
    };
  }

  // The read of one item refuses a file that is not UTF-8, so a list must not show it either (pm-hz2o6h).
  const bytes = await fs.readFile(filePath);
  const parsed = parseItemDocument(decodeUtf8File(bytes), {
    ...context.itemSchema(),
    format: revision.itemFormat,
    onWarning: (warning) => appendWarning(context.warnings, warning),
  });
  // Every part comes from these bytes, also one a tier still had, so that the digest stands for all of them.
  const split = splitHeavyMetadata(parsed.metadata);
  // The read of one item refuses a newer format, so the rows must not vouch for such a file.
  const contentHash = isSupportedItemFormat(parsed.metadata) ? digestItemFile(bytes) : undefined;
  markDocumentCacheMisses(
    context.state.misses,
    includeBody,
    includeCollections,
    entry !== undefined,
    body !== undefined,
    collections !== undefined,
  );
  return {
    ...revision,
    lightMetadata: split.light,
    heavyMetadata: includeCollections ? split.heavy : undefined,
    bodyLength: parsed.body.length,
    body: includeBody ? parsed.body : undefined,
    contentHash,
    documentHash: contentHash,
  };
}

function recordCachedDocumentCandidate(
  filePath: string,
  relativePath: string,
  context: DocumentCacheReadContext,
  parts: CachedDocumentReadParts,
): void {
  context.state.newEntries[relativePath] = {
    mtime_ms: parts.mtimeMs,
    ctime_ms: parts.ctimeMs,
    size: parts.size,
    metadata: parts.lightMetadata,
    body_length: parts.bodyLength,
    content_hash: parts.contentHash,
  };
  if (context.includeBody && parts.body !== undefined) {
    context.state.newBodies[relativePath] = {
      content_hash: parts.documentHash,
      mtime_ms: parts.mtimeMs,
      ctime_ms: parts.ctimeMs,
      size: parts.size,
      body: parts.body,
    };
  }
  if (context.includeCollections && parts.heavyMetadata !== undefined) {
    context.state.newCollections[relativePath] = {
      content_hash: parts.documentHash,
      mtime_ms: parts.mtimeMs,
      ctime_ms: parts.ctimeMs,
      size: parts.size,
      collections: parts.heavyMetadata,
    };
  }

  const metadata = context.includeCollections
    ? mergeHeavyMetadata(parts.lightMetadata, parts.heavyMetadata)
    : parts.lightMetadata;
  const existing = context.state.documentsById.get(metadata.id);
  const candidate: CachedDocumentCandidate = {
    metadata,
    body: parts.body,
    item_format: parts.itemFormat,
    item_path: filePath,
    content_hash: parts.documentHash,
  };
  if (
    shouldRecordCachedDocumentCandidate(
      existing?.itemFormat,
      parts.itemFormat,
      context.preferredFormat,
    )
  ) {
    context.state.documentsById.set(metadata.id, {
      candidate,
      itemFormat: parts.itemFormat,
    });
  }
}

async function processCachedDocumentFile(
  folder: string,
  filePath: string,
  relativePath: string,
  context: DocumentCacheReadContext,
): Promise<void> {
  try {
    const parts = await readCachedDocumentParts(
      filePath,
      relativePath,
      context,
    );
    recordCachedDocumentCandidate(filePath, relativePath, context, parts);
  } catch {
    appendWarning(
      context.omissions,
      `item_list_item_read_failed:${folder}/${path.basename(filePath)}`,
    );
  }
}

function selectPreviousMetadataEntries(
  existingCache: CacheEnvelope | null,
  contextFingerprint: string,
): Record<string, CachedEntry> {
  return existingCache &&
    existingCache.context_fingerprint === contextFingerprint
    ? existingCache.entries
    : {};
}

function selectPreviousBodyEntries(
  existingBodyCache: BodyCacheEnvelope | null,
  contextFingerprint: string,
): Record<string, CachedBody> {
  return existingBodyCache &&
    existingBodyCache.context_fingerprint === contextFingerprint
    ? existingBodyCache.bodies
    : {};
}

function selectPreviousCollectionEntries(
  existingCollectionsCache: CollectionsCacheEnvelope | null,
  contextFingerprint: string,
): Record<string, CachedCollections> {
  return existingCollectionsCache &&
    existingCollectionsCache.context_fingerprint === contextFingerprint
    ? existingCollectionsCache.collections
    : {};
}

function createDocumentCacheMutableState(): DocumentCacheMutableState {
  return {
    newEntries: {},
    newBodies: {},
    newCollections: {},
    documentsById: new Map<
      string,
      { candidate: CachedDocumentCandidate; itemFormat: ItemFormat }
    >(),
    misses: {
      metadata: false,
      body: false,
      collections: false,
    },
  };
}

/** Scan in bounded batches so a complete corpus cannot exhaust host file descriptors. */
async function processCachedDocumentFiles(
  dirResults: Array<{ folder: string; dirPath: string; files: string[] }>,
  context: DocumentCacheReadContext,
): Promise<void> {
  const parseTasks: Array<Promise<void>> = [];
  for (const { folder, dirPath, files } of dirResults) {
    for (const file of files) {
      if (!isItemDocumentFile(file)) {
        continue;
      }
      const filePath = path.join(dirPath, file);
      const relativePath = path.relative(context.pmRoot, filePath);
      parseTasks.push(
        processCachedDocumentFile(folder, filePath, relativePath, context),
      );
      if (parseTasks.length === 32) {
        await Promise.all(parseTasks);
        parseTasks.length = 0;
      }
    }
  }
  await Promise.all(parseTasks);
}

async function persistMetadataCacheIfNeeded(params: {
  pmRoot: string;
  contextFingerprint: string;
  sourceCursor: string;
  existingCache: CacheEnvelope | null;
  previousEntries: Record<string, CachedEntry>;
  directorySignatures: DirectorySignatures;
  state: DocumentCacheMutableState;
  minimumIndexedItems: number;
  includeCollections: boolean;
  /** The read left out an item or a folder it could not read, so its rows are not the whole tracker. */
  incomplete: boolean;
}): Promise<void> {
  const metadataDirty =
    params.state.misses.metadata ||
    Object.keys(params.previousEntries).length !==
      Object.keys(params.state.newEntries).length ||
    !directorySignaturesMatch(
      params.existingCache?.directory_signatures,
      params.directorySignatures,
    );
  // An index vouches for the whole tracker without a warning, so a read that left something out withdraws it, and
  // every read checks the files until nothing is left out. What it parsed stays cached (pm-hz2o6h).
  if (params.incomplete && (await loadDerivedIndexManifest(params.pmRoot)) !== null) await withdrawItemMetadataDerivedIndex(params.pmRoot);
  if (
    !metadataDirty &&
    params.existingCache !== null &&
    params.existingCache.context_fingerprint === params.contextFingerprint &&
    // A retained context's cache (a schema restored after another was indexed) is current, but the published index
    // may still be the other context's, which this context's readers refuse: republish it (pm-bivcrl).
    (params.incomplete || (await publishedUnderContext(params.pmRoot, params.contextFingerprint, params)))
  ) {
    return;
  }
  try {
    await persistCache(getCachePath(params.pmRoot), {
      version: CACHE_VERSION,
      context_fingerprint: params.contextFingerprint,
      source_cursor: params.sourceCursor,
      directory_signatures: params.directorySignatures,
      entries: params.state.newEntries,
    });
    if (params.incomplete) return;
    const manifest: DerivedIndexManifest = {
      version: CACHE_VERSION,
      context_fingerprint: params.contextFingerprint,
      source_cursor: params.sourceCursor,
      entry_count: Object.keys(params.state.newEntries).length,
      directory_signatures: params.directorySignatures,
      linked_files_indexed: params.includeCollections,
    };
    await persistCache(getManifestCachePath(params.pmRoot), manifest);
    const rows = [...params.state.documentsById.values()].map(
      ({ candidate }) => ({
        relativePath: path.relative(params.pmRoot, candidate.item_path),
        metadata: splitHeavyMetadata(candidate.metadata).light,
        // A light read never loaded the files, so it must not publish an item as linking none (pm-bivcrl).
        ...(params.includeCollections ? { linkedFiles: candidate.metadata.files ?? [] } : {}),
      }),
    );
    if (rows.length >= params.minimumIndexedItems) {
      await rebuildItemMetadataQueryIndex({
        pmRoot: params.pmRoot,
        contextFingerprint: params.contextFingerprint,
        sourceCursor: params.sourceCursor,
        rows,
      }).catch(async (error: unknown) => {
        // No index holds the linked files, so the next read that loads them publishes again.
        await persistCache(getManifestCachePath(params.pmRoot), { ...manifest, linked_files_indexed: false });
        throw error;
      });
    } else {
      await removeItemMetadataQueryIndex(params.pmRoot);
    }
  } catch {
    // Cache persistence is best-effort; authoritative item reads rebuild it.
  }
}

async function persistBodyCacheIfNeeded(params: {
  pmRoot: string;
  contextFingerprint: string;
  sourceCursor: string;
  existingBodyCache: BodyCacheEnvelope | null;
  previousBodies: Record<string, CachedBody>;
  state: DocumentCacheMutableState;
}): Promise<void> {
  const bodyDirty =
    params.state.misses.body ||
    Object.keys(params.previousBodies).length !==
      Object.keys(params.state.newBodies).length;
  if (
    !bodyDirty &&
    params.existingBodyCache !== null &&
    params.existingBodyCache.context_fingerprint === params.contextFingerprint
  ) {
    return;
  }
  await persistCache(getBodyCachePath(params.pmRoot), {
    version: CACHE_VERSION,
    context_fingerprint: params.contextFingerprint,
    source_cursor: params.sourceCursor,
    bodies: params.state.newBodies,
  }).catch(() => {});
}

async function persistCollectionsCacheIfNeeded(params: {
  pmRoot: string;
  contextFingerprint: string;
  sourceCursor: string;
  existingCollectionsCache: CollectionsCacheEnvelope | null;
  previousCollections: Record<string, CachedCollections>;
  state: DocumentCacheMutableState;
}): Promise<void> {
  const collectionsDirty =
    params.state.misses.collections ||
    Object.keys(params.previousCollections).length !==
      Object.keys(params.state.newCollections).length;
  if (
    !collectionsDirty &&
    params.existingCollectionsCache !== null &&
    params.existingCollectionsCache.context_fingerprint ===
      params.contextFingerprint
  ) {
    return;
  }
  await persistCache(getCollectionsCachePath(params.pmRoot), {
    version: CACHE_VERSION,
    context_fingerprint: params.contextFingerprint,
    source_cursor: params.sourceCursor,
    collections: params.state.newCollections,
  }).catch(() => {});
}

/** The generation readers see: the manifest, or the delta a mutation published onto it. */
function publishedGeneration(manifest: DerivedIndexManifest, delta: DerivedIndexDeltaEnvelope | null): Pick<DerivedIndexManifest, "source_cursor" | "directory_signatures"> {
  return delta?.context_fingerprint === manifest.context_fingerprint && delta.base_source_cursor === manifest.source_cursor ? delta : manifest;
}

/**
 * Withdraw the published index. The next read checks each file again, parses only what changed and publishes anew.
 * The item is already stored when a mutation withdraws, so a failure is a warning like that of a failed refresh.
 */
export async function withdrawItemMetadataDerivedIndex(pmRoot: string): Promise<string[]> {
  // Each part goes on its own: a change file or query index left behind by the first failure would still be read.
  const removeEach = (cachePaths: readonly string[]) => cachePaths.map(async (cachePath) => {
    await fs.rm(cachePath, { force: true });
    envelopeMemo.delete(cachePath);
  });
  const removed = await Promise.allSettled([...removeEach([getManifestCachePath(pmRoot), getDeltaCachePath(pmRoot)]), removeItemMetadataQueryIndex(pmRoot)]);
  if (removed.every(({ status }) => status === "fulfilled")) return [];
  // The part that stayed may still vouch for the copies of the items, so they go too, as after any failed refresh.
  await Promise.allSettled(removeEach([getCachePath(pmRoot), getBodyCachePath(pmRoot), getCollectionsCachePath(pmRoot)]));
  return ["metadata_derived_index_refresh_failed"];
}

/** Marks a release that holds no lock. Each SDK entry point bundles its own copy of this module, and all share the key. */
const HOLDS_NO_LOCK = Symbol.for("pm-cli.derived-index.holds-no-lock");
/** What a writer gets while no index is large enough to need the lock. All writers share it, so none can change it. */
const NO_DERIVED_INDEX_LOCK = Object.freeze(Object.assign(async (): Promise<void> => {}, { [HOLDS_NO_LOCK]: true }));

/**
 * Read the published index generation when the item folders still match it, else null. Call it right before the item is
 * stored, with what {@link acquireItemMetadataDerivedIndexLock} returned, and hand the result to
 * {@link publishItemMetadataDerivedIndex}: folders a git pull changed, or an index another process publishes meanwhile,
 * may hold what this write never saw (pm-dt6atk). A writer that found no index to lock never vouches for one a read
 * has built since, because writers holding the lock do not wait for it.
 */
export async function readVerifiedItemMetadataGeneration(pmRoot: string, releaseLock: () => Promise<void>): Promise<string | null> {
  const manifest = await loadDerivedIndexManifest(pmRoot);
  if (manifest === null || (HOLDS_NO_LOCK in releaseLock && manifest.entry_count >= DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS)) return null;
  const delta = await loadDerivedIndexDelta(pmRoot);
  if (delta.invalid) return null;
  const { source_cursor: cursor, directory_signatures: recorded } = publishedGeneration(manifest, delta.envelope);
  const folders = Object.keys(recorded);
  // A scan the folders changed under records none.
  return folders.length > 0 && directorySignaturesMatch(recorded, await readDirectorySignatures(pmRoot, folders)) ? cursor : null;
}

/** Acquire the cross-process derived-index writer lock when an index exists. */
export async function acquireItemMetadataDerivedIndexLock(
  pmRoot: string,
  author: string,
  options: ItemMetadataDerivedIndexLockOptions = {},
): Promise<() => Promise<void>> {
  const cache = await loadDerivedIndexManifest(pmRoot);
  if (
    options.required !== true &&
    (cache === null || cache.entry_count < DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS)
  ) {
    return NO_DERIVED_INDEX_LOCK;
  }
  return acquireLock(
    pmRoot,
    DERIVED_INDEX_LOCK_ID,
    30,
    author,
    false,
    false,
    3_000,
  );
}

/** One authoritative item commit projected into the rebuildable index. */
export interface ItemMetadataDerivedIndexMutation {
  /** Tracker root containing the derived cache. */
  pmRoot: string;
  /** Preferred item format folded into the cache schema fingerprint. */
  preferredFormat: ItemFormat | undefined;
  /** Runtime item-type folder mapping. */
  typeToFolder: Record<string, string>;
  /** Runtime schema folded into the cache schema fingerprint. */
  schema: RuntimeSchemaSettings | undefined;
  /** Committed item path, or deleted item path when document is null. */
  itemPath: string;
  /** Previous path removed by a format or type migration. */
  previousItemPath?: string;
  /** Committed document, or null for deletion. */
  document: ItemDocument | null;
}

/** Read-only identity of the effective rebuildable metadata projection. */
export interface ItemMetadataDerivedIndexState {
  /** Cursor shared by the base manifest and its collapsed mutation delta. */
  source_cursor: string;
  /** Number of authoritative rows recorded when the base manifest was built. */
  entry_count: number;
}

/** The read context a derived-index row was resolved under: rows resolve statuses and fields through the schema. */
export interface ItemMetadataDerivedIndexReadContext {
  /** Preferred item format of the read. */
  preferredFormat: ItemFormat | undefined;
  /** Type-to-folder map of the read. */
  typeToFolder: Record<string, string>;
  /** Runtime schema the read resolves item metadata through. */
  schema: RuntimeSchemaSettings | undefined;
}

/** Read the effective derived-index cursor without exposing cache file layout. */
export async function readItemMetadataDerivedIndexState(
  pmRoot: string,
  folders?: readonly string[],
): Promise<ItemMetadataDerivedIndexState | null> {
  return readItemMetadataDerivedIndexStateUnder(pmRoot, folders, undefined);
}

/**
 * Read the derived-index cursor for a reader of its rows, which admits the index only when it was published under the
 * reader's context: a row resolved through another schema (one a status removal read before it changed the schema,
 * or one a hand edit replaced) holds statuses this read would not resolve the same way (pm-bivcrl). Internal: every
 * SDK reader of index rows calls it; a reader of the cursor alone calls readItemMetadataDerivedIndexState.
 */
export async function readItemMetadataDerivedIndexStateUnder(
  pmRoot: string,
  folders: readonly string[] | undefined,
  context: ItemMetadataDerivedIndexReadContext | undefined,
): Promise<ItemMetadataDerivedIndexState | null> {
  // The cursor stands for the published items, and this read already goes by others.
  if (hasUnpublishedItems(pmRoot)) return null;
  const manifest = await loadDerivedIndexManifest(pmRoot);
  if (manifest === null) return null;
  if (context !== undefined && manifest.context_fingerprint !== computeContextFingerprint(context.preferredFormat, context.typeToFolder, context.schema, resolveActiveExtensionFieldNames())) {
    return null;
  }
  const delta = await loadDerivedIndexDelta(pmRoot);
  if (delta.invalid) {
    await discardUnusableIndex(pmRoot).catch(() => {});
    return null;
  }
  const published = publishedGeneration(manifest, delta.envelope);
  if (
    folders &&
    !directorySignaturesMatch(
      published.directory_signatures,
      await readDirectorySignatures(pmRoot, folders),
    )
  ) {
    return null;
  }
  return { source_cursor: published.source_cursor, entry_count: manifest.entry_count };
}

function relativeIndexPath(pmRoot: string, itemPath: string): string | null {
  const relative = path.relative(pmRoot, itemPath);
  return relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
    ? null
    : relative;
}

async function removeDerivedIndexFiles(pmRoot: string): Promise<void> {
  await Promise.all(
    [
      getCachePath(pmRoot),
      getBodyCachePath(pmRoot),
      getCollectionsCachePath(pmRoot),
      getDeltaCachePath(pmRoot),
      getManifestCachePath(pmRoot),
    ].map(async (cachePath) => {
      await fs.rm(cachePath, { force: true });
      envelopeMemo.delete(cachePath);
    }),
  );
  await removeItemMetadataQueryIndex(pmRoot);
}

/** Remove an index a read found damaged, so that the next one rebuilds it. A read that writes no cache leaves it, unused. */
async function discardUnusableIndex(pmRoot: string): Promise<void> {
  if (mayWriteCaches()) await removeDerivedIndexFiles(pmRoot);
}

async function createDerivedIndexDeltaChange(params: {
  mutation: ItemMetadataDerivedIndexMutation;
}): Promise<DerivedIndexDeltaChange> {
  if (params.mutation.document === null) {
    return { entry: null, body: null, collections: null };
  }
  const stat = await fs.stat(params.mutation.itemPath);
  const split = splitHeavyMetadata(params.mutation.document.metadata);
  const signature = {
    mtime_ms: stat.mtimeMs,
    ctime_ms: stat.ctimeMs,
    size: stat.size,
  };
  return {
    entry: {
      ...signature,
      metadata: split.light,
      body_length: params.mutation.document.body.length,
    },
    body: { ...signature, body: params.mutation.document.body },
    collections: {
      ...signature,
      collections: split.heavy,
    },
  };
}

function selectDerivedIndexDeltaChanges(
  delta: DerivedIndexDeltaEnvelope | null,
  contextFingerprint: string,
  baseSourceCursor: string,
): Record<string, DerivedIndexDeltaChange> {
  return delta?.context_fingerprint === contextFingerprint &&
    delta.base_source_cursor === baseSourceCursor
    ? structuredClone(delta.changes)
    : {};
}

/** Bring the query index to a write that was just published, or remove it where it is of another generation. */
async function publishQueryIndexRow(
  { document, pmRoot }: ItemMetadataDerivedIndexMutation,
  published: { contextFingerprint: string; expectedSourceCursor: string; sourceCursor: string; relativePath: string; previousRelativePath: string | undefined },
): Promise<void> {
  const { previousRelativePath, relativePath, ...generation } = published;
  const isUpdated = await updateItemMetadataQueryIndex({
    pmRoot,
    ...generation,
    row: document === null ? null : { relativePath, metadata: splitHeavyMetadata(document.metadata).light, linkedFiles: document.metadata.files },
    deletedRelativePaths: [...(previousRelativePath === undefined ? [] : [previousRelativePath]), ...(document === null ? [relativePath] : [])],
  });
  if (!isUpdated) await removeItemMetadataQueryIndex(pmRoot);
}

/**
 * What becomes of an index that is not of the schema an item was stored under. A registration may have handed it over
 * before this write, or while it ran, so it can vouch for an older row of the item, and the folder need not show that.
 */
async function publishOntoOtherIndex(pmRoot: string, index: DerivedIndexManifest | null): Promise<string[]> {
  return index === null ? [] : withdrawItemMetadataDerivedIndex(pmRoot);
}

/**
 * Project one already-committed authoritative item write into every compatible
 * derived-index tier. Callers hold {@link acquireItemMetadataDerivedIndexLock}
 * from before the item write until this function finishes, so independent pm
 * mutations cannot publish a cursor that omits a concurrent write. One small
 * atomic delta carries the shared source cursor and all tier projections, so
 * mutation cost is bounded by changed items instead of total workspace size.
 * Any refresh failure deletes the rebuildable cache so the next read scans.
 * The write is published only onto `startedFrom`, what {@link readVerifiedItemMetadataGeneration} returned right
 * before the item was stored; any other generation is withdrawn. Left out, the caller vouches for the item folders.
 */
export async function publishItemMetadataDerivedIndex(
  mutation: ItemMetadataDerivedIndexMutation,
  startedFrom?: string | null,
): Promise<string[]> {
  const relativePath = relativeIndexPath(mutation.pmRoot, mutation.itemPath);
  const previousRelativePath = mutation.previousItemPath
    ? relativeIndexPath(mutation.pmRoot, mutation.previousItemPath)
    : undefined;
  if (relativePath === null || previousRelativePath === null) {
    await removeDerivedIndexFiles(mutation.pmRoot);
    return ["metadata_derived_index_path_invalidated"];
  }
  try {
    const contextFingerprint = computeContextFingerprint(
      mutation.preferredFormat,
      mutation.typeToFolder,
      mutation.schema,
      resolveActiveExtensionFieldNames(),
    );
    const existingCache = await loadDerivedIndexManifest(mutation.pmRoot);
    if (existingCache?.context_fingerprint !== contextFingerprint) return publishOntoOtherIndex(mutation.pmRoot, existingCache);
    const baseSourceCursor = existingCache.source_cursor;
    const delta = await loadDerivedIndexDelta(mutation.pmRoot);
    if (delta.invalid) {
      await removeDerivedIndexFiles(mutation.pmRoot);
      return ["metadata_derived_index_refresh_failed"];
    }
    const changes = selectDerivedIndexDeltaChanges(
      delta.envelope,
      contextFingerprint,
      baseSourceCursor,
    );
    const expectedSourceCursor = publishedGeneration(existingCache, delta.envelope).source_cursor;
    if (startedFrom !== undefined && startedFrom !== expectedSourceCursor) return withdrawItemMetadataDerivedIndex(mutation.pmRoot);
    if (previousRelativePath !== undefined) {
      changes[previousRelativePath] = {
        entry: null,
        body: null,
        collections: null,
      };
    }
    changes[relativePath] = await createDerivedIndexDeltaChange({ mutation });
    const sourceCursor = randomUUID();
    await persistCache(getDeltaCachePath(mutation.pmRoot), {
      version: CACHE_VERSION,
      context_fingerprint: contextFingerprint,
      base_source_cursor: baseSourceCursor,
      source_cursor: sourceCursor,
      directory_signatures: await readDirectorySignatures(mutation.pmRoot, [
        ...new Set(Object.values(mutation.typeToFolder)),
      ]),
      changes,
    });
    await publishQueryIndexRow(mutation, { contextFingerprint, expectedSourceCursor, sourceCursor, relativePath, previousRelativePath });
    return [];
  } catch {
    await removeDerivedIndexFiles(mutation.pmRoot).catch(() => {});
    return ["metadata_derived_index_refresh_failed"];
  }
}

/** Publish one item commit of a host that knows nothing outside pm changed the item folders since the index was built. */
export async function refreshItemMetadataDerivedIndex(
  mutation: ItemMetadataDerivedIndexMutation,
): Promise<string[]> {
  return publishItemMetadataDerivedIndex(mutation);
}

function sortedCachedDocumentCandidates(
  state: DocumentCacheMutableState,
): CachedDocumentCandidate[] {
  return [...state.documentsById.values()]
    .sort((left, right) =>
      left.candidate.metadata.id.localeCompare(right.candidate.metadata.id),
    )
    .map((entry) => entry.candidate);
}

/** Documents the list cache options payload exchanged by command, SDK, and package integrations. */
export interface ListCacheOptions {
  /** When false, item bodies are neither loaded from nor written to the separate body cache. Metadata-only callers (`pm list`, stats, deps, activity, …) skip the large body cache entirely; only body consumers (search/reindex) pay for it. */
  includeBody?: boolean;
  /** When false, heavy collection fields (comments/notes/learnings/files/tests/ test_runs/docs) are neither loaded from nor written to the separate collections cache, and are absent from the returned metadata. Light-only callers (`pm list` compact, stats, deps, activity, calendar, close) skip the large collections cache entirely. Defaults to true so any caller that does read those fields stays correct. */
  includeCollections?: boolean;
  /** Force canonical item enumeration and authoritative file reads even when stat-matched cache tiers or a fresh derived index are available. Validation, repair, migration, and equivalence tests use this correctness path. */
  forceSourceScan?: boolean;
  /** Minimum item count required before the directory-signature derived-index fast path is used. Defaults to 500 so small workspaces preserve per-file external-edit detection; tests and specialized SDK hosts may lower it explicitly. */
  derivedIndexMinimumItems?: number;
  /** Optional cache-rebuild diagnostics kept separate from item-read warnings. */
  cacheDiagnostics?: string[];
}

function cacheTierMatchesContext(
  envelope: BodyCacheEnvelope | CollectionsCacheEnvelope | null,
  contextFingerprint: string,
  sourceCursor: string,
): boolean {
  return (
    envelope?.context_fingerprint === contextFingerprint &&
    envelope.source_cursor === sourceCursor
  );
}

function hasEveryDerivedIndexPart(
  keys: readonly string[],
  includeBody: boolean,
  includeCollections: boolean,
  previousBodies: Record<string, CachedBody>,
  previousCollections: Record<string, CachedCollections>,
): boolean {
  return keys.every(
    (key) =>
      (!includeBody || previousBodies[key] !== undefined) &&
      (!includeCollections || previousCollections[key] !== undefined),
  );
}

function candidatesFromDerivedIndex(params: {
  pmRoot: string;
  preferredFormat: ItemFormat | undefined;
  includeBody: boolean;
  includeCollections: boolean;
  previousEntries: Record<string, CachedEntry>;
  previousBodies: Record<string, CachedBody>;
  previousCollections: Record<string, CachedCollections>;
}): CachedDocumentCandidate[] {
  const candidatesById = new Map<
    string,
    { candidate: CachedDocumentCandidate; itemFormat: ItemFormat }
  >();
  for (const [relativePath, entry] of Object.entries(params.previousEntries)) {
    const itemFormat = getItemFormatFromPath(relativePath);
    if (!itemFormat) {
      continue;
    }
    const metadata = params.includeCollections
      ? mergeHeavyMetadata(
          entry.metadata,
          params.previousCollections[relativePath]?.collections,
        )
      : entry.metadata;
    const existing = candidatesById.get(metadata.id);
    if (
      shouldRecordCachedDocumentCandidate(
        existing?.itemFormat,
        itemFormat,
        params.preferredFormat,
      )
    ) {
      candidatesById.set(metadata.id, {
        itemFormat,
        candidate: {
          metadata,
          body: params.includeBody
            ? params.previousBodies[relativePath]?.body
            : undefined,
          item_format: itemFormat,
          item_path: path.join(params.pmRoot, relativePath),
          content_hash: commonContentHash(
            entry,
            ...(params.includeBody ? [params.previousBodies[relativePath]] : []),
            ...(params.includeCollections ? [params.previousCollections[relativePath]] : []),
          ),
        },
      });
    }
  }
  return [...candidatesById.values()]
    .sort((left, right) =>
      left.candidate.metadata.id.localeCompare(right.candidate.metadata.id),
    )
    .map((entry) => entry.candidate);
}

/**
 * Whether the published index is this read context's. A retained context's cache serves a read only while it is;
 * otherwise the read scans once and republishes it (see persistMetadataCacheIfNeeded), so bounded reads use the index
 * again after a schema is restored (pm-bivcrl). A read that loads the collections also republishes an index a light
 * read published without linked files, so `files lookup` scans once and is served by the index again.
 */
async function publishedUnderContext(
  pmRoot: string,
  contextFingerprint: string,
  read: { includeCollections: boolean; minimumIndexedItems: number },
): Promise<boolean> {
  const manifest = await loadDerivedIndexManifest(pmRoot);
  if (manifest?.context_fingerprint !== contextFingerprint) return false;
  return !read.includeCollections || manifest.entry_count < read.minimumIndexedItems || manifest.linked_files_indexed === true;
}

function canUseDerivedIndex(params: {
  pmRoot: string;
  forceSourceScan: boolean;
  contextFingerprint: string;
  existingCache: CacheEnvelope | null;
  existingBodyCache: BodyCacheEnvelope | null;
  existingCollectionsCache: CollectionsCacheEnvelope | null;
  directorySignatures: DirectorySignatures;
  entryKeys: readonly string[];
  minimumIndexedItems: number;
  includeBody: boolean;
  includeCollections: boolean;
  previousBodies: Record<string, CachedBody>;
  previousCollections: Record<string, CachedCollections>;
}): boolean {
  if (
    params.forceSourceScan ||
    // A read before this one, which may not publish what it saw, found other items than the index has.
    hasUnpublishedItems(params.pmRoot) ||
    hasActiveOnReadHooks() ||
    params.existingCache?.context_fingerprint !== params.contextFingerprint ||
    params.entryKeys.length < params.minimumIndexedItems ||
    !directorySignaturesMatch(
      params.existingCache?.directory_signatures,
      params.directorySignatures,
    )
  ) {
    return false;
  }
  const requiredTiersMatch = [
    !params.includeBody ||
      cacheTierMatchesContext(
        params.existingBodyCache,
        params.contextFingerprint,
        params.existingCache.source_cursor,
      ),
    !params.includeCollections ||
      cacheTierMatchesContext(
        params.existingCollectionsCache,
        params.contextFingerprint,
        params.existingCache.source_cursor,
      ),
  ];
  return (
    requiredTiersMatch.every(Boolean) &&
    hasEveryDerivedIndexPart(
      params.entryKeys,
      params.includeBody,
      params.includeCollections,
      params.previousBodies,
      params.previousCollections,
    )
  );
}

/**
 * List all item documents using a persistent on-disk metadata cache. The
 * documents are the caller's own: the values of the cache, which later reads of
 * this process return again, are copied, so an edit of a result changes nothing
 * but that result (pm-wh7k9x).
 */
export async function listAllDocumentCandidatesCached(
  pmRoot: string,
  preferredFormat: ItemFormat | undefined,
  typeToFolder: Record<string, string>,
  warnings: string[] | undefined,
  schema: RuntimeSchemaSettings | undefined,
  options: ListCacheOptions = {},
): Promise<CachedDocumentCandidate[]> {
  const candidates = await listSharedDocumentCandidates(pmRoot, preferredFormat, typeToFolder, warnings, schema, options);
  return candidates.map((candidate) => ({ ...candidate, metadata: ownCopy(candidate.metadata) }));
}

/** Load the cache tiers a read uses, with the writes published onto them. */
async function loadCurrentCaches(
  pmRoot: string,
  contextFingerprint: string,
  read: { includeBody: boolean; includeCollections: boolean; cacheDiagnostics: string[] | undefined },
): Promise<{
  existingCache: CacheEnvelope | null;
  existingBodyCache: BodyCacheEnvelope | null;
  existingCollectionsCache: CollectionsCacheEnvelope | null;
}> {
  const delta = await loadDerivedIndexDelta(pmRoot);
  if (delta.invalid) {
    // The tiers miss the writes of a change file no one can read, such as one of another release. They go, and where
    // the tracker cannot be written they stay unused, so the read takes the item files either way.
    await discardUnusableIndex(pmRoot).catch(() => {});
    return { existingCache: null, existingBodyCache: null, existingCollectionsCache: null };
  }
  const existingCache = await loadCache(pmRoot, contextFingerprint, read.cacheDiagnostics);
  const existingBodyCache = read.includeBody ? await loadBodyCache(pmRoot, contextFingerprint) : null;
  const existingCollectionsCache = read.includeCollections ? await loadCollectionsCache(pmRoot, contextFingerprint) : null;
  applyDerivedIndexDelta(existingCache, existingBodyCache, existingCollectionsCache, delta.envelope);
  return { existingCache, existingBodyCache, existingCollectionsCache };
}

/** Whether the index read exactly these bytes of an item file under its schema, so that nothing has to decode them again to know that they can be read. */
export type ItemFileCoverage = (relativePath: string, bytes: Uint8Array) => boolean;

/**
 * Open the index to ask which item files it covers (pm-gh1969). Only the digest of the bytes counts, which the caller
 * reads from the file: no time of a file, and nothing else the index says about the item, which a schema can have
 * changed or left out. Without a usable index no file is covered.
 */
export async function openItemFileCoverage(
  pmRoot: string,
  context: { typeToFolder: Record<string, string>; schema: RuntimeSchemaSettings | undefined; extensionFieldNames: readonly string[] },
): Promise<ItemFileCoverage> {
  // How a file is read does not depend on the format the tracker prefers, but its index is kept under it.
  for (const format of ["toon", "json_markdown"] as const) {
    const fingerprint = computeContextFingerprint(format, context.typeToFolder, context.schema, context.extensionFieldNames);
    // Asking changes nothing, also where the index turns out to be damaged.
    const { existingCache } = await runWithoutCacheWrites(() => loadCurrentCaches(pmRoot, fingerprint, { includeBody: false, includeCollections: false, cacheDiagnostics: undefined }));
    if (existingCache?.context_fingerprint !== fingerprint) continue;
    return (relativePath, bytes) => {
      const known = existingCache.entries[relativePath]?.content_hash;
      return known !== undefined && known === digestItemFile(bytes);
    };
  }
  return () => false;
}

/** The item files two schemas read alike: every one, or those below the tracker root with these digests. */
export type AlikeItemFiles = "all" | ReadonlyMap<string, string>;

/**
 * What goes along of a cache tier: its cursor, and the rows that were read from exactly the bytes that were compared.
 * Nothing of a tier that belongs to another schema.
 */
function carriedTier<Tier extends { context_fingerprint: string; source_cursor: string }, Row extends CachedRow>(
  tier: Tier | null,
  contextFingerprint: string,
  alike: AlikeItemFiles,
  rowsOf: (tier: Tier) => Record<string, Row>,
): { cursor: string; rows: Record<string, Row> } | null {
  if (tier?.context_fingerprint !== contextFingerprint) return null;
  const isAlike = ([relativePath, row]: [string, Row]): boolean => alike === "all" || (row.content_hash !== undefined && row.content_hash === alike.get(relativePath));
  return { cursor: tier.source_cursor, rows: Object.fromEntries(Object.entries(rowsOf(tier)).filter(isAlike)) };
}

/** Whether a manifest, with the writes published onto it, stands for the rows of a schema that have this cursor. */
async function publishes(pmRoot: string, manifest: DerivedIndexManifest, contextFingerprint: string, cursor: string): Promise<boolean> {
  return manifest.context_fingerprint === contextFingerprint && publishedGeneration(manifest, (await loadDerivedIndexDelta(pmRoot)).envelope).source_cursor === cursor;
}

/** Hand the index over from one context to another, and leave it published only if no other writer can publish meanwhile. */
async function handIndexOver({ after, alike, before, isLocked, pmRoot }: { pmRoot: string; before: string; after: string; alike: AlikeItemFiles; isLocked: boolean }): Promise<void> {
  const manifest = await loadDerivedIndexManifest(pmRoot);
  const { existingCache, existingBodyCache, existingCollectionsCache } = await loadCurrentCaches(pmRoot, before, { includeBody: true, includeCollections: true, cacheDiagnostics: undefined });
  // A write of this process is applied to the rows in memory, so what belongs together is read before anything waits.
  const items = carriedTier(existingCache, before, alike, ({ entries }) => entries);
  if (existingCache === null || items === null || manifest?.context_fingerprint === after) return;
  const bodies = carriedTier(existingBodyCache, before, alike, (tier) => tier.bodies);
  const collections = carriedTier(existingCollectionsCache, before, alike, (tier) => tier.collections);
  const { directory_signatures: signatures } = existingCache;
  const entryCount = Object.keys(items.rows).length;
  const isComplete = entryCount === Object.keys(existingCache.entries).length;
  const published = isLocked && isComplete && manifest !== null && (await publishes(pmRoot, manifest, before, items.cursor)) ? manifest : null;
  // Without signatures no read takes the rows for the whole tracker. A cursor of their own keeps the writes published
  // onto another index, such as an earlier one of this schema, from giving them some.
  const source = { version: CACHE_VERSION, context_fingerprint: after, source_cursor: published ? items.cursor : randomUUID() };
  await persistCache(getCachePath(pmRoot), { ...source, directory_signatures: published ? signatures : {}, entries: items.rows });
  // A tier of another generation than the rows keeps a cursor that matches none.
  const sourceOf = (tier: { cursor: string }) => ({ ...source, source_cursor: tier.cursor === items.cursor ? source.source_cursor : randomUUID() });
  if (bodies) await persistCache(getBodyCachePath(pmRoot), { ...sourceOf(bodies), bodies: bodies.rows });
  if (collections) await persistCache(getCollectionsCachePath(pmRoot), { ...sourceOf(collections), collections: collections.rows });
  if (published) await publishHandedOver(pmRoot, before, published, { ...published, ...source, entry_count: entryCount, directory_signatures: signatures });
}

/** Publish an index that was handed over, in place of the one it was. */
async function publishHandedOver(pmRoot: string, before: string, from: DerivedIndexManifest, to: DerivedIndexManifest): Promise<void> {
  await carryItemMetadataQueryIndex({ pmRoot, from: before, to: to.context_fingerprint, sourceCursor: to.source_cursor });
  // A writer that began before there was an index to lock withdraws one it did not start from, and it stays withdrawn.
  if ((await loadDerivedIndexManifest(pmRoot))?.source_cursor !== from.source_cursor) return;
  // The rows hold the writes published since the index was built. The change file with them names the index before this
  // one, so no read applies it, and it stays: a writer may be replacing it just now.
  await persistCache(getManifestCachePath(pmRoot), to);
}

/**
 * Hand the index of one schema over to another that reads item files alike, so that the next listing decodes none of
 * them again (pm-schema-change-keeps-index). A row goes along only when it was read from exactly the bytes that were
 * compared. With every row, and while no other writer can publish, the index stays published; else the next listing
 * looks at each file and decodes the rest. That holds for every tracker too small for the lock of the index, where a
 * write that overlaps another one may still have to withdraw it. An index that a listing has built for the new schema
 * meanwhile is newer than these rows, and stays.
 */
export async function carryItemMetadataIndex({ alike, author, from, pmRoot, to }: {
  pmRoot: string;
  author: string;
  from: ItemMetadataDerivedIndexReadContext;
  to: ItemMetadataDerivedIndexReadContext;
  alike: AlikeItemFiles;
}): Promise<void> {
  const extensionFieldNames = resolveActiveExtensionFieldNames();
  const [before, after] = [from, to].map((context) => computeContextFingerprint(context.preferredFormat, context.typeToFolder, context.schema, extensionFieldNames)) as [string, string];
  if (before === after) return;
  const releaseLock = await acquireItemMetadataDerivedIndexLock(pmRoot, author);
  try {
    await handIndexOver({ pmRoot, before, after, alike, isLocked: !(HOLDS_NO_LOCK in releaseLock) });
  } finally {
    await releaseLock();
  }
}

/** What one scan of the item files found, and the cache tiers it started from. */
interface FinishedScan {
  pmRoot: string;
  contextFingerprint: string;
  folders: readonly string[];
  directorySignaturesBefore: DirectorySignatures;
  state: DocumentCacheMutableState;
  minimumIndexedItems: number;
  includeBody: boolean;
  includeCollections: boolean;
  existingCache: CacheEnvelope | null;
  existingBodyCache: BodyCacheEnvelope | null;
  existingCollectionsCache: CollectionsCacheEnvelope | null;
  previousEntries: Record<string, CachedEntry>;
  previousBodies: Record<string, CachedBody>;
  previousCollections: Record<string, CachedCollections>;
  /** The scan left out an item or a folder it could not read. */
  incomplete: boolean;
}

/** Whether the published index has the items as a scan found them. */
async function isPublished({ pmRoot, contextFingerprint, state, previousEntries, minimumIndexedItems, incomplete }: FinishedScan): Promise<boolean> {
  return (
    !incomplete &&
    !state.misses.metadata &&
    Object.keys(previousEntries).length === Object.keys(state.newEntries).length &&
    (await publishedUnderContext(pmRoot, contextFingerprint, { includeCollections: false, minimumIndexedItems }))
  );
}

/**
 * Write the cache tiers a finished scan changed, and publish the index when the scan saw the whole tracker. A read that
 * writes no cache only remembers, for the reads behind it, that the index has other items.
 */
async function keepScanForNextRead(scan: FinishedScan): Promise<void> {
  if (!mayWriteCaches()) {
    if (!(await isPublished(scan))) noteUnpublishedItems(scan.pmRoot);
    return;
  }
  const { pmRoot, contextFingerprint, folders, directorySignaturesBefore, state, minimumIndexedItems, includeBody, includeCollections } = scan;
  const { existingCache, existingBodyCache, existingCollectionsCache, previousEntries, previousBodies, previousCollections } = scan;
  const directorySignaturesAfter = await readDirectorySignatures(
    pmRoot,
    folders,
  );
  // Without signatures no read takes these entries for the whole tracker, whatever index another read publishes.
  const stableDirectorySignatures = !scan.incomplete && directorySignaturesMatch(
    directorySignaturesBefore,
    directorySignaturesAfter,
  )
    ? directorySignaturesAfter
    : {};
  const metadataChanged =
    state.misses.metadata ||
    Object.keys(previousEntries).length !==
      Object.keys(state.newEntries).length ||
    !directorySignaturesMatch(
      existingCache?.directory_signatures,
      stableDirectorySignatures,
    );
  const sourceCursor =
    metadataChanged || existingCache === null
      ? randomUUID()
      : existingCache.source_cursor;

  // Rewrite a cache file only when its contents changed: any re-parsed (missing or
  // stale) entry, or a different set of keys (additions/deletions).
  await persistMetadataCacheIfNeeded({
    pmRoot,
    contextFingerprint,
    sourceCursor,
    existingCache,
    previousEntries,
    directorySignatures: stableDirectorySignatures,
    state,
    minimumIndexedItems,
    includeCollections,
    incomplete: scan.incomplete,
  });

  if (includeBody) {
    await persistBodyCacheIfNeeded({
      pmRoot,
      contextFingerprint,
      sourceCursor,
      existingBodyCache,
      previousBodies,
      state,
    });
  }

  if (includeCollections) {
    await persistCollectionsCacheIfNeeded({
      pmRoot,
      contextFingerprint,
      sourceCursor,
      existingCollectionsCache,
      previousCollections,
      state,
    });
  }
}

/**
 * Read every item document, sharing its values with the cache of the process. A
 * read of pm uses this where it goes through many items and returns few: it
 * edits none of the values, and copies those it returns or gives to an extension.
 *
 * Metadata and bodies are stored in two separate cache files so the hot path
 * (`pm list` and friends, which discard bodies) never loads or rewrites the much
 * larger body payload. Each file is rewritten only when its contents actually
 * change, and per-file onRead hooks are dispatched only when an extension
 * registers one. Only files whose mtime/ctime/size changed since the last run are
 * re-parsed.
 */
export async function listSharedDocumentCandidates(
  pmRoot: string,
  preferredFormat: ItemFormat | undefined,
  typeToFolder: Record<string, string>,
  warnings: string[] | undefined,
  schema: RuntimeSchemaSettings | undefined,
  options: ListCacheOptions = {},
): Promise<CachedDocumentCandidate[]> {
  const includeBody = options.includeBody !== false;
  const includeCollections = options.includeCollections !== false;
  const extensionFieldNames = resolveActiveExtensionFieldNames();
  const contextFingerprint = computeContextFingerprint(
    preferredFormat,
    typeToFolder,
    schema,
    extensionFieldNames,
  );

  const { existingCache, existingBodyCache, existingCollectionsCache } = await loadCurrentCaches(pmRoot, contextFingerprint, {
    includeBody,
    includeCollections,
    cacheDiagnostics: options.cacheDiagnostics,
  });
  const previousEntries = selectPreviousMetadataEntries(
    existingCache,
    contextFingerprint,
  );
  const previousBodies = selectPreviousBodyEntries(
    existingBodyCache,
    contextFingerprint,
  );
  const previousCollections = selectPreviousCollectionEntries(
    existingCollectionsCache,
    contextFingerprint,
  );

  const folders = [...new Set(Object.values(typeToFolder))];
  const directorySignaturesBefore = await readDirectorySignatures(
    pmRoot,
    folders,
  );
  const entryKeys = Object.keys(previousEntries);
  const minimumIndexedItems = Math.max(
    1,
    Math.floor(
      options.derivedIndexMinimumItems ?? DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS,
    ),
  );
  if (
    canUseDerivedIndex({
      pmRoot,
      forceSourceScan: options.forceSourceScan === true,
      contextFingerprint,
      existingCache,
      existingBodyCache,
      existingCollectionsCache,
      directorySignatures: directorySignaturesBefore,
      entryKeys,
      minimumIndexedItems,
      includeBody,
      includeCollections,
      previousBodies,
      previousCollections,
    }) &&
    (await publishedUnderContext(pmRoot, contextFingerprint, { includeCollections, minimumIndexedItems }))
  ) {
    return candidatesFromDerivedIndex({
      pmRoot,
      preferredFormat,
      includeBody,
      includeCollections,
      previousEntries,
      previousBodies,
      previousCollections,
    });
  }

  const omissions: string[] = [];
  const dirResults = await Promise.all(
    folders.map((folder) => readItemDirectoryFiles(pmRoot, folder, omissions)),
  );

  const dispatchReadHooks = hasActiveOnReadHooks();
  const state = createDocumentCacheMutableState();
  let itemSchema: ItemDocumentFormatOptions | undefined;
  const context: DocumentCacheReadContext = {
    pmRoot,
    preferredFormat,
    warnings,
    omissions,
    itemSchema: () => (itemSchema ??= withResolvedItemSchema({ schema, extensionFieldNames })),
    includeBody,
    includeCollections,
    forceSourceRead: options.forceSourceScan === true,
    dispatchReadHooks,
    previousEntries,
    previousBodies,
    previousCollections,
    state,
  };

  await processCachedDocumentFiles(dirResults, context);
  for (const omission of omissions) appendWarning(warnings, omission);
  await keepScanForNextRead({
    pmRoot, contextFingerprint, folders, directorySignaturesBefore, state, minimumIndexedItems, includeBody, includeCollections,
    existingCache, existingBodyCache, existingCollectionsCache, previousEntries, previousBodies, previousCollections,
    incomplete: omissions.length > 0,
  });

  return sortedCachedDocumentCandidates(state);
}

/** Implements list all documents cached for the public runtime surface of this module. */
export async function listAllDocumentsCached(
  pmRoot: string,
  preferredFormat: ItemFormat | undefined,
  typeToFolder: Record<string, string>,
  warnings: string[] | undefined,
  schema: RuntimeSchemaSettings | undefined,
): Promise<ItemDocument[]> {
  const candidates = await listAllDocumentCandidatesCached(
    pmRoot,
    preferredFormat,
    typeToFolder,
    warnings,
    schema,
    {
      includeBody: false,
    },
  );
  return candidates.map((candidate) => ({
    metadata: candidate.metadata,
    body: candidate.body ?? "",
  }));
}

/**
 * Light variant of {@link listAllDocumentsCached}: returns metadata WITHOUT the heavy
 * collection fields (comments/notes/learnings/files/tests/test_runs/docs), skipping the
 * large collections cache entirely. Only safe for callers that read just the light
 * scalar/small fields (id/title/status/type/priority/parent/tags/dates/dependencies/…).
 */
export async function listAllDocumentsCachedLight(
  pmRoot: string,
  preferredFormat: ItemFormat | undefined,
  typeToFolder: Record<string, string>,
  warnings: string[] | undefined,
  schema: RuntimeSchemaSettings | undefined,
): Promise<ItemDocument[]> {
  const candidates = await listAllDocumentCandidatesCached(
    pmRoot,
    preferredFormat,
    typeToFolder,
    warnings,
    schema,
    {
      includeBody: false,
      includeCollections: false,
    },
  );
  return candidates.map((candidate) => ({
    metadata: candidate.metadata,
    body: candidate.body ?? "",
  }));
}
