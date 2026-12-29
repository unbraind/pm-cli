/**
 * @module sdk/graph/assembly
 *
 * Builds the shared workspace relationship graph consumed by dependency
 * queries, bounded context packets, impact analysis, and governance audits.
 * Assembly normalizes hierarchy, legacy scalar blockers, and structured
 * dependency edges into one deterministic {@link RelationshipGraph}, classifies
 * dangling references without mutating their holders, and materializes missing
 * endpoints as placeholder nodes so bounded traversals can explain absent work
 * instead of silently dropping it.
 */
import { dependencyProvenanceKey, dependencyTargetKey, isBlockedByScalarSourceKind, statedDependencySourceKind } from "../../core/item/dependency-reference.js";
import type { Dependency, ItemStatus } from "../../types/index.js";
import {
  RelationshipGraph,
  type RelationshipKindRegistry,
} from "../relationships.js";
import {
  isExternalDependencyReference,
  isExternalDependencySourceKind,
} from "../dependency-provenance.js";
import {
  analyzeHierarchyIntegrity,
  type HierarchyIntegrityAnalysis,
} from "./hierarchy-integrity.js";
import { resolveWorkspaceRelationshipKindRegistry } from "./workspace-relationship-kind-registry.js";

export { resolveWorkspaceRelationshipKindRegistry } from "./workspace-relationship-kind-registry.js";

/** Minimal item shape inspected by dependency-reference governance. */
export interface DependencyReferenceHolder {
  /** Stable item identifier. */
  id: string;
  /** Lifecycle status used to separate actionable work from historical debt. */
  status: ItemStatus;
  /** Optional hierarchy parent reference. */
  parent?: string;
  /** Optional legacy scalar blocker reference. */
  blocked_by?: string;
  /** Structured dependency edges. */
  dependencies?: Dependency[];
}

/** Storage surface that contributed a normalized dependency reference. */
export type DependencyReferenceSource = "parent" | "blocked_by" | "dependency";

/** One normalized dependency reference whose target is absent from the tracker. */
export interface DanglingDependencyReference {
  /** Item that owns the reference. */
  holder_id: string;
  /** Missing referenced item id or legacy sentinel. */
  target_id: string;
  /** Relationship field or dependency kind. */
  kind: string;
  /** Storage surface that owns the reference and determines its remediation. */
  source: DependencyReferenceSource;
  /** Current lifecycle status of the holder. */
  holder_status: ItemStatus;
  /** Whether the holder is terminal and therefore historical, non-actionable debt. */
  legacy_terminal: boolean;
  /** Whether the target is the pre-structured-dependency `no-active-blocker` sentinel. */
  no_active_blocker_sentinel: boolean;
}

/** Actionable and historical partitions returned by dependency-reference governance. */
export interface DanglingDependencyReferenceSummary {
  /** Missing references held by active items; these may affect scheduling and should gate validation. */
  active: DanglingDependencyReference[];
  /** Missing references held only by terminal items; retained as informational history debt. */
  legacy_terminal: DanglingDependencyReference[];
  /** Legacy sentinel rows across active and terminal holders, called out separately from typo-like ids. */
  no_active_blocker_sentinels: DanglingDependencyReference[];
}

/** Normalize a decoded reference target and reject empty legacy placeholders. */
function normalizeDependencyReferenceTarget(
  target: unknown,
): string | undefined {
  if (typeof target !== "string") return undefined;
  const normalized = target.trim();
  if (
    !normalized ||
    ["none", "null", "n/a", "na"].includes(normalized.toLowerCase())
  )
    return undefined;
  return normalized;
}

/** Normalize a graph target while removing the historical no-blocker marker. */
export function normalizeDependencyGraphTarget(
  target: unknown,
): string | undefined {
  const normalized = normalizeDependencyReferenceTarget(target);
  return normalized?.toLowerCase() === "no-active-blocker"
    ? undefined
    : normalized;
}

/** Return whether edge provenance assigns a normalized target to the external graph namespace. */
function isExternalGraphReference(
  target: unknown,
  sourceKind?: string,
  externalAllowed = true,
): boolean {
  const normalized = normalizeDependencyReferenceTarget(target);
  return (
    externalAllowed &&
    (isExternalDependencySourceKind(sourceKind) ||
      (normalized !== undefined && isExternalDependencyReference(normalized)))
  );
}

/** Resolve one normalized edge target through the namespace selected by its provenance. */
function resolveGraphReferenceTarget(
  target: string,
  sourceKind: string | undefined,
  canonicalIds: ReadonlyMap<string, string>,
  externalGraphIds: ReadonlyMap<string, string>,
): string {
  return isExternalGraphReference(target, sourceKind)
    ? externalGraphIds.get(target)!
    : canonicalIds.get(target.toLowerCase())!;
}

/**
 * Resolve the default workspace relationship-kind registry: the built-in kinds
 * merged with every active extension-contributed relationship-kind
 * registration. Assembly, mutation advisories, and standalone graph consumers
 * share this resolution so custom ordering semantics apply identically on
 * every surface.
 */
/** One raw stored dependency row duplicated verbatim on a single holder. */
export interface DuplicateDependencyRow {
  /** Item that stores the duplicated row. */
  holder_id: string;
  /** Referenced target id in its first stored spelling. */
  target_id: string;
  /** Stored relationship kind shared by every duplicate occurrence. */
  kind: string;
  /** Total stored occurrences of the identical row (always >= 2). */
  occurrences: number;
  /** The source a caller stated for the repeated rows; absent when pm named it. */
  source_kind?: string;
  /** Current lifecycle status of the holder. */
  holder_status: ItemStatus;
  /** Whether the holder is terminal and the duplication is historical debt. */
  legacy_terminal: boolean;
}

/** One holder whose scalar blocker and structured ordering row assert opposite precedence. */
export interface OrderingStorageContradiction {
  /** Item storing both contradictory representations. */
  holder_id: string;
  /** Target named by both the scalar blocker and structured dependency row. */
  target_id: string;
  /** Structured ordering kind that places the holder before the target. */
  dependency_kind: string;
  /** Current lifecycle status of the holder. */
  holder_status: ItemStatus;
  /** Whether the holder is terminal and the contradiction is historical debt. */
  legacy_terminal: boolean;
}

/** Compare text case-insensitively with an exact-spelling deterministic tie-breaker. */
function compareCaseFoldedText(left: string, right: string): number {
  const normalizedLeft = left.toLowerCase();
  const normalizedRight = right.toLowerCase();
  if (normalizedLeft !== normalizedRight)
    return normalizedLeft < normalizedRight ? -1 : 1;
  if (left !== right) return left < right ? -1 : 1;
  return 0;
}

/**
 * The source of a row that the `blocked_by` scalar wrote. Repeats that all come
 * from it name it, so folding them leaves the row to the scalar.
 */
function scalarSourceKind(sourceKind: string | undefined): string | undefined {
  return isBlockedByScalarSourceKind(sourceKind) ? sourceKind : undefined;
}

/** Count one holder's dependency rows by kind and case-insensitive target, and by provenance when a caller stated the source. */
function countDependencyRowIdentities(
  item: DependencyReferenceHolder,
): Map<string, { target_id: string; kind: string; source_kind: string | undefined; count: number }> {
  const occurrences = new Map<
    string,
    { target_id: string; kind: string; source_kind: string | undefined; count: number }
  >();
  for (const dependency of item.dependencies ?? []) {
    if (typeof dependency !== "object" || dependency === null) continue;
    const legacyDependency = dependency as Partial<Dependency>;
    const target = normalizeDependencyReferenceTarget(legacyDependency.id);
    if (!target) continue;
    const kind =
      typeof legacyDependency.kind === "string"
        ? legacyDependency.kind
        : "related";
    const source = statedDependencySourceKind(legacyDependency.source_kind);
    const key = `${kind}\u0000${dependencyTargetKey(target, legacyDependency.source_kind)}\u0000${source === undefined ? "" : dependencyProvenanceKey(legacyDependency)}`;
    const existing = occurrences.get(key);
    const named = source ?? scalarSourceKind(legacyDependency.source_kind);
    if (existing) {
      existing.count += 1;
      existing.source_kind = named && existing.source_kind;
    } else occurrences.set(key, { target_id: target, kind, source_kind: named, count: 1 });
  }
  return occurrences;
}

/**
 * Collect raw stored dependency rows whose identity — holder, kind and
 * case-insensitive target — appears more than once on one item. A row with a
 * source the caller stated also has its source, author and date in its identity,
 * because an update keeps such rows apart (GH-1928). Graph
 * construction deduplicates these by edge identity, so the assembled graph and
 * every projection built on it cannot see them; this pre-assembly scan is the
 * only surface that reports the storage-layer defect.
 */
export function collectDuplicateDependencyRows(
  items: readonly DependencyReferenceHolder[],
  isTerminal: (status: ItemStatus) => boolean = (status) =>
    status === "closed" || status === "canceled",
): DuplicateDependencyRow[] {
  const rows: DuplicateDependencyRow[] = [];
  for (const item of items) {
    if (typeof item?.id !== "string" || item.id.trim().length === 0) continue;
    for (const entry of countDependencyRowIdentities(item).values()) {
      if (entry.count < 2) continue;
      rows.push({
        holder_id: item.id.trim(),
        target_id: entry.target_id,
        kind: entry.kind,
        ...(entry.source_kind === undefined ? {} : { source_kind: entry.source_kind }),
        occurrences: entry.count,
        holder_status: item.status,
        legacy_terminal: isTerminal(item.status),
      });
    }
  }
  return rows.sort((left, right) => {
    const holderCompare = compareCaseFoldedText(
      left.holder_id,
      right.holder_id,
    );
    if (holderCompare !== 0) return holderCompare;
    const targetCompare = compareCaseFoldedText(
      left.target_id,
      right.target_id,
    );
    if (targetCompare !== 0) return targetCompare;
    return compareCaseFoldedText(left.kind, right.kind);
  });
}

/** Decode one dependency row only when it contradicts the holder's scalar blocker. */
function decodeOrderingStorageContradiction(
  item: DependencyReferenceHolder,
  blocker: string,
  dependency: Dependency,
  isTerminal: (status: ItemStatus) => boolean,
  registry: RelationshipKindRegistry,
): OrderingStorageContradiction | undefined {
  if (typeof dependency !== "object" || dependency === null) return undefined;
  const target = normalizeDependencyReferenceTarget(dependency.id);
  if (
    !target ||
    dependencyTargetKey(target, dependency.source_kind) !==
      dependencyTargetKey(blocker)
  )
    return undefined;
  const definition = registry.resolve(
    typeof dependency.kind === "string" ? dependency.kind : "related",
  );
  if (
    definition?.ordering !== true ||
    (definition.precedence ?? "source_before_target") !== "source_before_target"
  )
    return undefined;
  return {
    holder_id: item.id.trim(),
    target_id: target,
    dependency_kind: definition.kind,
    holder_status: item.status,
    legacy_terminal: isTerminal(item.status),
  };
}

/**
 * Collect storage rows where `blocked_by: target` places the target before the
 * holder while a same-target structured ordering dependency places the holder
 * before the target. The contradictory rows form an artificial two-node cycle
 * after graph assembly, so this pre-assembly evidence identifies the exact row
 * to remove instead of reporting only strongly connected component members.
 */
export function collectOrderingStorageContradictions(
  items: readonly DependencyReferenceHolder[],
  isTerminal: (status: ItemStatus) => boolean = (status) =>
    status === "closed" || status === "canceled",
  registry: RelationshipKindRegistry = resolveWorkspaceRelationshipKindRegistry(),
): OrderingStorageContradiction[] {
  const contradictions = new Map<string, OrderingStorageContradiction>();
  for (const item of items) {
    if (typeof item?.id !== "string" || item.id.trim().length === 0) continue;
    const blocker = normalizeDependencyReferenceTarget(item.blocked_by);
    if (!blocker) continue;
    for (const dependency of item.dependencies ?? []) {
      const row = decodeOrderingStorageContradiction(
        item,
        blocker,
        dependency,
        isTerminal,
        registry,
      );
      if (!row) continue;
      contradictions.set(
        `${row.holder_id.toLowerCase()}\u0000${row.target_id.toLowerCase()}\u0000${row.dependency_kind}`,
        row,
      );
    }
  }
  return [...contradictions.values()].sort((left, right) => {
    const holderCompare = compareCaseFoldedText(
      left.holder_id,
      right.holder_id,
    );
    if (holderCompare !== 0) return holderCompare;
    const targetCompare = compareCaseFoldedText(
      left.target_id,
      right.target_id,
    );
    if (targetCompare !== 0) return targetCompare;
    return compareCaseFoldedText(left.dependency_kind, right.dependency_kind);
  });
}

/**
 * Classify missing hierarchy and dependency targets without mutating their holders.
 *
 * Consumers provide the workspace's terminal-status predicate so custom lifecycle
 * schemas receive the same active-versus-historical behavior as the built-in
 * closed/canceled statuses.
 */
export function collectDanglingDependencyReferences(
  items: readonly DependencyReferenceHolder[],
  isTerminal: (status: ItemStatus) => boolean = (status) =>
    status === "closed" || status === "canceled",
): DanglingDependencyReferenceSummary {
  const safeItems = items.filter(
    (item) => typeof item?.id === "string" && item.id.trim().length > 0,
  );
  const knownIds = new Set(
    safeItems.map((item) => item.id.trim().toLowerCase()),
  );
  const rows = new Map<string, DanglingDependencyReference>();
  const addReference = (
    item: DependencyReferenceHolder,
    target: unknown,
    kind: string,
    source: DependencyReferenceSource,
    externalAllowed: boolean,
  ): void => {
    const normalized = normalizeDependencyReferenceTarget(target);
    if (
      !normalized ||
      knownIds.has(normalized.toLowerCase()) ||
      isExternalGraphReference(normalized, undefined, externalAllowed)
    ) {
      return;
    }
    const row: DanglingDependencyReference = {
      holder_id: item.id.trim(),
      target_id: normalized,
      kind,
      source,
      holder_status: item.status,
      legacy_terminal: isTerminal(item.status),
      no_active_blocker_sentinel:
        normalized.toLowerCase() === "no-active-blocker",
    };
    rows.set(
      `${row.holder_id}::${row.target_id}::${row.kind}::${row.source}`,
      row,
    );
  };
  for (const item of safeItems) {
    addReference(item, item.parent, "parent", "parent", false);
    addReference(item, item.blocked_by, "blocked_by", "blocked_by", true);
    for (const dependency of item.dependencies ?? []) {
      // Public SDK callers may supply legacy or JSON-decoded payloads that do
      // not yet satisfy the current structured dependency contract.
      if (typeof dependency !== "object" || dependency === null) {
        continue;
      }
      const legacyDependency = dependency as Partial<Dependency>;
      if (isExternalDependencySourceKind(legacyDependency.source_kind)) {
        continue;
      }
      addReference(
        item,
        legacyDependency.id,
        typeof legacyDependency.kind === "string"
          ? legacyDependency.kind
          : "related",
        "dependency",
        true,
      );
    }
  }
  const sorted = [...rows.values()].sort(
    (left, right) =>
      left.holder_id.localeCompare(right.holder_id) ||
      left.target_id.localeCompare(right.target_id) ||
      left.kind.localeCompare(right.kind) ||
      left.source.localeCompare(right.source),
  );
  const legacyTerminal = sorted.filter((row) => row.legacy_terminal);
  return {
    active: sorted.filter((row) => !row.legacy_terminal),
    legacy_terminal: legacyTerminal,
    no_active_blocker_sentinels: sorted.filter(
      (row) => row.no_active_blocker_sentinel,
    ),
  };
}

/** Return unique real missing targets while excluding the legacy no-blocker sentinel. */
export function collectMissingDependencyTargetIds(
  dangling: DanglingDependencyReferenceSummary,
): string[] {
  const targets = new Map<string, string>();
  for (const reference of [...dangling.active, ...dangling.legacy_terminal]) {
    if (reference.no_active_blocker_sentinel) continue;
    const target = reference.target_id.trim();
    const key = target.toLowerCase();
    if (!targets.has(key)) targets.set(key, target);
  }
  return [...targets.values()].sort((left, right) => left.localeCompare(right));
}

/** Return unique explicitly external dependency targets in deterministic order. */
export function collectExternalDependencyTargetIds(
  items: readonly DependencyReferenceHolder[],
): string[] {
  const targets = new Map<string, string>();
  for (const item of items) {
    const scalarBlocker = normalizeDependencyGraphTarget(item.blocked_by);
    if (
      scalarBlocker &&
      isExternalGraphReference(scalarBlocker) &&
      !targets.has(scalarBlocker)
    ) {
      targets.set(scalarBlocker, scalarBlocker);
    }
    for (const dependency of item.dependencies ?? []) {
      if (
        typeof dependency !== "object" ||
        dependency === null ||
        !isExternalGraphReference(dependency.id, dependency.source_kind)
      ) {
        continue;
      }
      const id = normalizeDependencyGraphTarget(dependency.id);
      if (id && !targets.has(id)) {
        targets.set(id, id);
      }
    }
  }
  return [...targets.values()].sort((left, right) => left.localeCompare(right));
}

/** Item shape accepted by workspace relationship-graph assembly. */
export interface WorkspaceRelationshipItem extends DependencyReferenceHolder {
  /** Human-readable title projected into per-node details. */
  title: string;
  /** Optional item type powering per-type coverage profiles and policies. */
  type?: string;
}

/** Compact node projection paired with the assembled graph. */
export interface WorkspaceRelationshipNodeDetails {
  /** Stable node identifier. */
  id: string;
  /** Human-readable node title, or a `[missing]` marker for absent endpoints. */
  title: string;
  /** Lifecycle status, or the `missing` marker status for absent endpoints. */
  status: string;
  /** Item type when the source item declared one; absent on missing placeholders. */
  type?: string;
}

/** Assembled workspace relationship graph with governance side-products. */
export interface WorkspaceRelationshipAssembly {
  /** Deterministic relationship graph including missing placeholder nodes. */
  graph: RelationshipGraph;
  /** Per-node compact details covering real and missing nodes. */
  details: WorkspaceRelationshipNodeDetails[];
  /** Lowercased identifiers of materialized missing endpoints. */
  missingIdSet: Set<string>;
  /** Dangling-reference classification computed during assembly. */
  dangling: DanglingDependencyReferenceSummary;
  /** Raw same-identity duplicated dependency rows found before graph dedup. */
  duplicateRows: DuplicateDependencyRow[];
  /** Scalar-versus-structured ordering contradictions found before graph normalization. */
  orderingContradictions?: OrderingStorageContradiction[];
  /** Raw legacy alias rows grouped by accepted spelling before graph canonicalization. */
  legacyAliasCounts: Record<string, number>;
  /** Shared hierarchy analysis retained across ordinary object spread copies. */
  hierarchyIntegrity?: HierarchyIntegrityAnalysis;
}

const hierarchyIntegrityByAssembly = new WeakMap<
  WorkspaceRelationshipAssembly,
  HierarchyIntegrityAnalysis
>();

/** Read the hierarchy analysis paired with an assembly created by this module. */
export function getWorkspaceHierarchyIntegrity(
  assembly: WorkspaceRelationshipAssembly,
): HierarchyIntegrityAnalysis | undefined {
  return (
    assembly.hierarchyIntegrity ?? hierarchyIntegrityByAssembly.get(assembly)
  );
}

/** Count raw dependency rows that use a registered compatibility alias instead of its canonical kind. */
export function collectLegacyDependencyAliasCounts(
  items: readonly DependencyReferenceHolder[],
  registry: RelationshipKindRegistry = resolveWorkspaceRelationshipKindRegistry(),
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    for (const dependency of item.dependencies ?? []) {
      if (typeof dependency !== "object" || dependency === null) continue;
      const rawKind = (dependency as Partial<Dependency>).kind;
      if (typeof rawKind !== "string") continue;
      const normalized = rawKind.trim().toLowerCase().replaceAll("-", "_");
      const definition = registry.resolve(rawKind);
      if (definition && normalized !== definition.kind) {
        counts[normalized] = (counts[normalized] ?? 0) + 1;
      }
    }
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

/**
 * Build the shared workspace relationship graph including missing placeholder
 * nodes. One assembly serves every bounded query in an invocation — dependency
 * trees, context packets, impact analysis, path enumeration, and governance
 * audits — so the full-workspace normalization cost is paid once instead of
 * once per query surface.
 */
export function assembleWorkspaceRelationshipGraph(
  items: readonly WorkspaceRelationshipItem[],
  isTerminal?: (status: ItemStatus) => boolean,
  registry?: RelationshipKindRegistry,
): WorkspaceRelationshipAssembly {
  const relationshipRegistry =
    registry ?? resolveWorkspaceRelationshipKindRegistry();
  const safeItems = items.filter(
    (item) => typeof item?.id === "string" && item.id.trim().length > 0,
  );
  const canonicalIds = new Map(
    safeItems.map((item) => [item.id.trim().toLowerCase(), item.id.trim()]),
  );
  const dangling = collectDanglingDependencyReferences(safeItems, isTerminal);
  const missingIds = collectMissingDependencyTargetIds(dangling);
  for (const id of missingIds) canonicalIds.set(id.toLowerCase(), id);
  const externalIds = collectExternalDependencyTargetIds(safeItems);
  const usedGraphIds = new Set(canonicalIds.keys());
  const externalGraphIds = new Map<string, string>();
  for (const id of externalIds) {
    let graphId = id;
    while (usedGraphIds.has(graphId.toLowerCase())) {
      graphId = `external:${graphId}`;
    }
    externalGraphIds.set(id, graphId);
    usedGraphIds.add(graphId.toLowerCase());
  }
  const graphItems = safeItems.map((item) => {
    const parent = normalizeDependencyGraphTarget(item.parent);
    const blocker = normalizeDependencyGraphTarget(item.blocked_by);
    const dependencies = (item.dependencies ?? []).flatMap((rawDependency) => {
      if (typeof rawDependency !== "object" || rawDependency === null)
        return [];
      const dependency = rawDependency as Partial<Dependency>;
      const target = normalizeDependencyGraphTarget(dependency.id);
      if (!target) return [];
      const targetId = resolveGraphReferenceTarget(
        target,
        dependency.source_kind,
        canonicalIds,
        externalGraphIds,
      );
      return [
        {
          id: targetId,
          kind:
            typeof dependency.kind === "string" ? dependency.kind : "related",
        },
      ];
    });
    return {
      id: item.id.trim(),
      ...(parent ? { parent: canonicalIds.get(parent.toLowerCase())! } : {}),
      ...(blocker
        ? {
            blocked_by: resolveGraphReferenceTarget(
              blocker,
              undefined,
              canonicalIds,
              externalGraphIds,
            ),
          }
        : {}),
      dependencies,
    };
  });
  const hierarchyIntegrity = analyzeHierarchyIntegrity(
    safeItems,
    isTerminal,
    relationshipRegistry,
  );
  const assembly: WorkspaceRelationshipAssembly = {
    graph: RelationshipGraph.fromItems(
      [
        ...graphItems,
        ...missingIds.map((id) => ({ id })),
        ...externalIds.map((id) => ({
          id: externalGraphIds.get(id)!,
        })),
      ],
      relationshipRegistry,
    ),
    details: [
      ...safeItems.map((item) => ({
        id: item.id.trim(),
        title: item.title,
        status: item.status,
        ...(typeof item.type === "string" && item.type.trim().length > 0
          ? { type: item.type.trim() }
          : {}),
      })),
      ...missingIds.map((id) => ({
        id,
        title: `[missing] ${id}`,
        status: "missing",
      })),
      ...externalIds.map((id) => ({
        id: externalGraphIds.get(id)!,
        title: `[external] ${id}`,
        status: "external",
      })),
    ],
    missingIdSet: new Set(missingIds.map((id) => id.toLowerCase())),
    dangling,
    duplicateRows: collectDuplicateDependencyRows(safeItems, isTerminal),
    orderingContradictions: collectOrderingStorageContradictions(
      safeItems,
      isTerminal,
      relationshipRegistry,
    ),
    legacyAliasCounts: collectLegacyDependencyAliasCounts(
      safeItems,
      relationshipRegistry,
    ),
    hierarchyIntegrity,
  };
  hierarchyIntegrityByAssembly.set(assembly, hierarchyIntegrity);
  return assembly;
}
