/**
 * @module sdk/graph/durable-cache
 *
 * Durable, rebuildable graph query index persisted under the workspace
 * `runtime/` cache directory. One-shot CLI invocations lose the in-process
 * {@link WorkspaceGraphCache} memo between commands; this store persists the
 * fingerprint-keyed deterministic query results (and the audit census
 * baseline) across processes so repeated bounded queries on an unchanged
 * workspace are answered without re-running assembly-derived analysis. The
 * index is never authoritative: every entry is rebuildable from item storage,
 * a fingerprint mismatch invalidates the whole envelope, corrupt or
 * version-drifted files are ignored and rewritten, and writes are atomic
 * (temp-file rename) so a crash can never publish a torn index. Persistence
 * is optional for small projects: envelopes are written only above an item
 * threshold or after an explicit `pm graph index --rebuild` opt-in.
 */
import path from "node:path";
import {
  readFileIfExists,
  removeFileIfExists,
  writeFileAtomic,
} from "../../core/fs/fs-utils.js";
import { acquireLock } from "../../core/lock/lock.js";
import { mayWriteCaches } from "../../core/store/cache-write-scope.js";
import {
  isSemanticContextKind,
  type RelationshipAuditFindingCode,
  type RelationshipAuditSnapshot,
  type RelationshipCoverageProfile,
} from "./governance.js";
import { RELATIONSHIP_AUDIT_FINDING_CODES } from "./governance-contracts.js";
import { validLifecycleSnapshot } from "./lifecycle-coverage.js";

/** Envelope format version; any change invalidates persisted entries. */
export const GRAPH_DURABLE_CACHE_VERSION = 3;

/** Workspaces below this item count skip implicit persistence. */
export const GRAPH_DURABLE_CACHE_MIN_ITEMS = 500;

/** Maximum memoized query results retained in one persisted envelope. */
const MAX_DURABLE_RESULTS = 64;
const DURABLE_GRAPH_CACHE_LOCK_ID = "graph-durable-cache";

/** Serialize cache read-merge-write and clear operations across processes. */
function acquireDurableGraphCacheLock(
  pmRoot: string,
): Promise<() => Promise<void>> {
  return acquireLock(
    pmRoot,
    DURABLE_GRAPH_CACHE_LOCK_ID,
    30,
    `graph-cache:${process.pid}`,
    false,
    false,
    3_000,
  );
}

/** Persisted durable graph cache envelope keyed by one workspace fingerprint. */
export interface DurableGraphCacheEnvelope {
  /** Envelope format version guarding decode compatibility. */
  version: number;
  /** Full workspace graph fingerprint every entry answers for. */
  fingerprint: string;
  /** ISO timestamp of the last persisted write. */
  saved_at: string;
  /** Deterministic query results keyed by their canonical query key. */
  results: Record<string, unknown>;
}

/** Compact durable index status projection for observability surfaces. */
export interface DurableGraphCacheStatus {
  /** Whether an envelope file exists on disk. */
  exists: boolean;
  /** Whether the stored fingerprint matches the current workspace snapshot. */
  fresh: boolean;
  /** Stored entry count, 0 when absent. */
  entry_count: number;
  /** Truncated stored fingerprint, absent when no envelope exists. */
  fingerprint?: string;
  /** ISO timestamp of the last persisted write, absent when no envelope exists. */
  saved_at?: string;
  /** Envelope file size in bytes, absent when no envelope exists. */
  bytes?: number;
}

/** Resolve the durable graph cache file path for one workspace root. */
export function durableGraphCachePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime", "graph-cache.json");
}

/** Resolve the persisted audit census baseline path for one workspace root. */
export function graphAuditBaselinePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime", "graph-audit-baseline.json");
}

/** Decode one persisted JSON envelope, returning undefined on any defect. */
function decodeEnvelope(
  raw: string | null,
): DurableGraphCacheEnvelope | undefined {
  if (raw === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as DurableGraphCacheEnvelope).version !==
        GRAPH_DURABLE_CACHE_VERSION ||
      typeof (parsed as DurableGraphCacheEnvelope).fingerprint !== "string" ||
      typeof (parsed as DurableGraphCacheEnvelope).saved_at !== "string" ||
      typeof (parsed as DurableGraphCacheEnvelope).results !== "object" ||
      (parsed as DurableGraphCacheEnvelope).results === null ||
      Array.isArray((parsed as DurableGraphCacheEnvelope).results)
    )
      return undefined;
    return parsed as DurableGraphCacheEnvelope;
  } catch {
    // Corrupt or torn writes must never break queries; the index rebuilds.
    return undefined;
  }
}

/** One opened durable index view bound to the current workspace fingerprint. */
export interface DurableGraphCacheView {
  /** Whether any envelope file exists on disk, fresh or not. */
  exists: boolean;
  /** Whether the stored envelope answers for the current fingerprint. */
  fresh: boolean;
  /** Fingerprint-fresh persisted query results; empty when absent or stale. */
  results: Record<string, unknown>;
}

/**
 * Open the persisted envelope against the current workspace fingerprint. A
 * missing, corrupt, version-drifted, or fingerprint-mismatched envelope reads
 * as empty so stale entries can never answer for a mutated workspace.
 */
export async function openDurableGraphCache(
  pmRoot: string,
  fingerprint: string,
): Promise<DurableGraphCacheView> {
  const raw = await readFileIfExists(durableGraphCachePath(pmRoot));
  const envelope = decodeEnvelope(raw);
  const fresh = envelope?.fingerprint === fingerprint;
  return {
    exists: raw !== null,
    fresh,
    results: fresh ? envelope!.results : {},
  };
}

/**
 * Persist one query result into the durable envelope, replacing any envelope
 * recorded for a different fingerprint and trimming the oldest entries beyond
 * the retention bound. A cross-process lock protects the read-merge-write, and
 * the final write is atomic, so concurrent queries retain each other's entries.
 */
export async function persistDurableGraphResult(
  pmRoot: string,
  fingerprint: string,
  view: DurableGraphCacheView,
  queryKey: string,
  result: unknown,
): Promise<void> {
  if (!mayWriteCaches()) return;
  const release = await acquireDurableGraphCacheLock(pmRoot);
  try {
    const envelope = decodeEnvelope(
      await readFileIfExists(durableGraphCachePath(pmRoot)),
    );
    const results =
      envelope?.fingerprint === fingerprint ? envelope.results : {};
    delete results[queryKey];
    results[queryKey] = result;
    const keys = Object.keys(results);
    for (const stale of keys.slice(
      0,
      Math.max(0, keys.length - MAX_DURABLE_RESULTS),
    ))
      delete results[stale];
    await writeFileAtomic(
      durableGraphCachePath(pmRoot),
      JSON.stringify({
        version: GRAPH_DURABLE_CACHE_VERSION,
        fingerprint,
        saved_at: new Date().toISOString(),
        results,
      }),
    );
    view.results = results;
  } finally {
    await release();
  }
}

/** Delete the persisted durable graph cache envelope when present. */
export async function clearDurableGraphCache(pmRoot: string): Promise<void> {
  const release = await acquireDurableGraphCacheLock(pmRoot);
  try {
    await removeFileIfExists(durableGraphCachePath(pmRoot));
  } finally {
    await release();
  }
}

/** Report the durable index status against the current workspace fingerprint. */
export async function durableGraphCacheStatus(
  pmRoot: string,
  fingerprint: string,
): Promise<DurableGraphCacheStatus> {
  const cachePath = durableGraphCachePath(pmRoot);
  const raw = await readFileIfExists(cachePath);
  const envelope = decodeEnvelope(raw);
  if (envelope === undefined)
    return { exists: raw !== null, fresh: false, entry_count: 0 };
  return {
    exists: true,
    fresh: envelope.fingerprint === fingerprint,
    entry_count: Object.keys(envelope.results).length,
    fingerprint: envelope.fingerprint.slice(0, 12),
    saved_at: envelope.saved_at,
    bytes: Buffer.byteLength(raw!, "utf8"),
  };
}

/**
 * Decide whether implicit persistence applies to this invocation. Small
 * workspaces skip the index unless an envelope already exists — the explicit
 * `pm graph index --rebuild` opt-in creates it and thereby enables writes.
 */
export function shouldPersistDurableGraphCache(
  itemCount: number,
  envelopeExists: boolean,
): boolean {
  return envelopeExists || itemCount >= GRAPH_DURABLE_CACHE_MIN_ITEMS;
}

/** Return whether a decoded value is a string-keyed non-negative integer count map. */
function isNonnegativeCountRecord(
  value: unknown,
): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every(isNonnegativeInteger);
}

/** Return whether a decoded value is a non-array record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Return whether a decoded value is a non-negative integer. */
function isNonnegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0;
}

/** Return whether a decoded value is a finite share in the inclusive unit interval. */
function isUnitShare(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

/** Apply a validator only when an optional decoded value is present. */
function isOptionalValid(
  value: unknown,
  validate: (candidate: unknown) => boolean,
): boolean {
  return value === undefined || validate(value);
}

/** Return whether a decoded record contains finite shares in the inclusive unit interval. */
function isUnitShareRecord(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every(isUnitShare);
}

/** Return whether every decoded item-type coverage entry contains valid counts. */
function isNonnegativeCoverageByTypeRecord(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Object.values(value).every(
    (entry) =>
      isRecord(entry) &&
      [entry.active, entry.isolated, entry.degree_leq_one].every(
        isNonnegativeInteger,
      ),
  );
}

interface DecodedGraphComposition {
  edge_share_by_kind: Record<string, number>;
  semantic_edges: number;
  semantic_edge_share: number;
}

type DecodedStructuralProfile = Pick<
  RelationshipCoverageProfile,
  | "edge_basis"
  | "recorded_nodes"
  | "informative_edges"
  | "redundant_edges"
  | "ordering_contradiction_edges"
  | "articulation_points"
  | "bridge_edges"
  | "outcome_nodes"
  | "active_outcome_reachable_nodes"
  | "active_outcome_unreachable_nodes"
  | "active_outcome_reachability_basis_points"
  | "terminal_nodes"
  | "terminal_outcome_reachable_nodes"
  | "terminal_outcome_unreachable_nodes"
  | "terminal_outcome_reachability_basis_points"
  | "outcome_reachable_nodes"
  | "outcome_unreachable_nodes"
  | "outcome_reachability_basis_points"
  | "finding_subjects_by_code"
>;

type DecodedInformativeProfile = Pick<
  RelationshipCoverageProfile,
  | "recorded_nodes"
  | "informative_edges"
  | "redundant_edges"
  | "ordering_contradiction_edges"
>;

/** Decode the additive information-bearing census as one coherent field group. */
function decodeInformativeProfile(
  profile: Record<string, unknown>,
  nodes: number,
  edges: number,
): DecodedInformativeProfile | undefined {
  const fields = [
    "recorded_nodes",
    "informative_edges",
    "redundant_edges",
    "ordering_contradiction_edges",
  ] as const;
  const presentCount = fields.filter(
    (field) => profile[field] !== undefined,
  ).length;
  if (presentCount !== 0 && presentCount !== fields.length) return undefined;
  if (!fields.every((field) => isOptionalValid(profile[field], isNonnegativeInteger)))
    return undefined;
  const decoded = {
    recorded_nodes: profile.recorded_nodes ?? nodes,
    informative_edges: profile.informative_edges ?? edges,
    redundant_edges: profile.redundant_edges ?? 0,
    ordering_contradiction_edges: profile.ordering_contradiction_edges ?? 0,
  } as Required<DecodedInformativeProfile>;
  return decoded.recorded_nodes <= nodes &&
    decoded.informative_edges <= edges &&
    decoded.redundant_edges <= edges &&
    decoded.ordering_contradiction_edges <= edges
    ? decoded
    : undefined;
}

/** Validate the optional structural census fields as one complete version group. */
function hasValidStructuralFields(
  profile: Record<string, unknown>,
  countFields: readonly string[],
  rateFields: readonly string[],
): boolean {
  const introducedFields = [
    ...countFields,
    ...rateFields,
    "finding_subjects_by_code",
  ];
  const presentCount = introducedFields.filter(
    (field) => profile[field] !== undefined,
  ).length;
  if (presentCount !== 0 && presentCount !== introducedFields.length)
    return false;
  return (
    countFields.every((field) =>
      isOptionalValid(profile[field], isNonnegativeInteger),
    ) &&
    rateFields.every(
      (field) =>
        isOptionalValid(profile[field], isNonnegativeInteger) &&
        (profile[field] === undefined || Number(profile[field]) <= 10_000),
    ) &&
    isOptionalValid(profile.finding_subjects_by_code, isNonnegativeCountRecord)
  );
}

/** Decode optional structural fields while normalizing pre-structure baselines. */
function decodeStructuralProfile(
  profile: Record<string, unknown>,
  affectedSubjectsByCode: Record<string, number>,
  nodes: number,
  edges: number,
): DecodedStructuralProfile | undefined {
  const informative = decodeInformativeProfile(profile, nodes, edges);
  if (informative === undefined) return undefined;
  const countFields = [
    "articulation_points",
    "bridge_edges",
    "outcome_nodes",
    "active_outcome_reachable_nodes",
    "active_outcome_unreachable_nodes",
    "terminal_nodes",
    "terminal_outcome_reachable_nodes",
    "terminal_outcome_unreachable_nodes",
    "outcome_reachable_nodes",
    "outcome_unreachable_nodes",
  ] as const;
  const rateFields = [
    "active_outcome_reachability_basis_points",
    "terminal_outcome_reachability_basis_points",
    "outcome_reachability_basis_points",
  ] as const;
  if (!hasValidStructuralFields(profile, countFields, rateFields))
    return undefined;
  if (
    profile.edge_basis !== undefined &&
    profile.edge_basis !== "deduplicated_directed"
  )
    return undefined;
  const findingSubjects = isNonnegativeCountRecord(
    profile.finding_subjects_by_code,
  )
    ? profile.finding_subjects_by_code
    : {};
  return {
    edge_basis: "deduplicated_directed",
    ...informative,
    ...Object.fromEntries(
      countFields.map((field) => [field, profile[field] ?? 0]),
    ),
    ...Object.fromEntries(
      rateFields.map((field) => [field, profile[field] ?? 0]),
    ),
    finding_subjects_by_code: Object.fromEntries(
      RELATIONSHIP_AUDIT_FINDING_CODES.map((code) => [
        code,
        findingSubjects[code] ?? affectedSubjectsByCode[code] ?? 0,
      ]),
    ) as Record<RelationshipAuditFindingCode, number>,
  } as DecodedStructuralProfile;
}

/** Decode and cross-check optional graph-composition fields as one coherent unit. */
function decodeGraphComposition(
  edges: number,
  edgesByKind: Record<string, number>,
  edgeShareByKind: unknown,
  semanticEdgesValue: unknown,
  semanticEdgeShareValue: unknown,
): DecodedGraphComposition | undefined {
  const values = [
    edgeShareByKind,
    semanticEdgesValue,
    semanticEdgeShareValue,
  ];
  const presentCount = values.filter((value) => value !== undefined).length;
  if (presentCount === 0) {
    return {
      edge_share_by_kind: {},
      semantic_edges: 0,
      semantic_edge_share: 0,
    };
  }
  if (
    presentCount !== values.length ||
    !isUnitShareRecord(edgeShareByKind) ||
    !isNonnegativeInteger(semanticEdgesValue) ||
    !isUnitShare(semanticEdgeShareValue)
  ) {
    return undefined;
  }
  const edgeEntries = Object.entries(edgesByKind);
  if (
    edgeEntries.reduce((sum, [, count]) => sum + count, 0) !== edges ||
    Object.keys(edgeShareByKind).length !== edgeEntries.length ||
    edgeEntries.some(
      ([kind, count]) =>
        edgeShareByKind[kind] !== (edges === 0 ? 0 : count / edges),
    )
  ) {
    return undefined;
  }
  const semanticEdges = edgeEntries.reduce(
    (sum, [kind, count]) =>
      sum + (isSemanticContextKind(kind) ? count : 0),
    0,
  );
  if (
    semanticEdgesValue !== semanticEdges ||
    semanticEdgeShareValue !== (edges === 0 ? 0 : semanticEdges / edges)
  ) {
    return undefined;
  }
  return {
    edge_share_by_kind: edgeShareByKind,
    semantic_edges: semanticEdgesValue,
    semantic_edge_share: semanticEdgeShareValue,
  };
}

/** Decode one persisted audit census baseline, undefined on any defect. */
function decodeBaseline(
  raw: string | null,
): RelationshipAuditSnapshot | undefined {
  if (raw === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return undefined;
    const snapshot = parsed as Partial<RelationshipAuditSnapshot>;
    const profile = snapshot.profile;
    if (typeof snapshot.saved_at !== "string") return undefined;
    if (typeof snapshot.fingerprint !== "string") return undefined;
    const affectedSubjectsByCode = snapshot.affected_subjects_by_code;
    if (!isNonnegativeCountRecord(affectedSubjectsByCode)) {
      return undefined;
    }
    if (!isRecord(profile) || !validLifecycleSnapshot(profile)) return undefined;
    if (
      ![
        profile.nodes,
        profile.edges,
        profile.active_nodes,
        profile.missing_nodes,
        profile.isolated_active_nodes,
        profile.degree_leq_one_active_nodes,
      ].every(isNonnegativeInteger)
    ) {
      return undefined;
    }
    if (!isNonnegativeCountRecord(profile.edges_by_kind)) return undefined;
    if (
      !isOptionalValid(
        profile.coverage_by_type,
        isNonnegativeCoverageByTypeRecord,
      )
    ) {
      return undefined;
    }
    const composition = decodeGraphComposition(
      profile.edges,
      profile.edges_by_kind,
      profile.edge_share_by_kind,
      profile.semantic_edges,
      profile.semantic_edge_share,
    );
    if (composition === undefined) return undefined;
    const structural = decodeStructuralProfile(
      profile,
      affectedSubjectsByCode,
      profile.nodes,
      profile.edges,
    );
    if (structural === undefined) return undefined;
    const { coverage_by_type = {} } = profile;
    return {
      ...snapshot,
      profile: {
        ...profile,
        ...composition,
        ...structural,
        coverage_by_type,
      },
    } as RelationshipAuditSnapshot;
  } catch {
    return undefined;
  }
}

/** Load the persisted audit census baseline when present and decodable. */
export async function loadGraphAuditBaseline(
  pmRoot: string,
): Promise<RelationshipAuditSnapshot | undefined> {
  return decodeBaseline(await readFileIfExists(graphAuditBaselinePath(pmRoot)));
}

/** Atomically persist one audit census snapshot as the comparison baseline. */
export async function saveGraphAuditBaseline(
  pmRoot: string,
  snapshot: RelationshipAuditSnapshot,
): Promise<void> {
  await writeFileAtomic(
    graphAuditBaselinePath(pmRoot),
    JSON.stringify(snapshot),
  );
}
