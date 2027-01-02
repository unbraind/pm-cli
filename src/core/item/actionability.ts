/**
 * @module core/item/actionability
 *
 * Pure, dependency-aware actionability model shared by the `pm next` command and
 * the close-time auto-unblock sweep. It answers "what is ready to work on now?"
 * without any I/O: given a candidate set and the surrounding corpus it partitions
 * work into READY items (active, leaf, no open blockers) and BLOCKED items (active
 * leaf waiting on at least one open blocker). Keeping the logic here — rather than
 * inside a CLI command — makes it trivially testable and reusable, and gives the
 * `blocked_by` resolution a single source of truth.
 */
import { isTerminalStatus, normalizeStatusForRegistry } from "./status.js";
import type { RuntimeStatusRegistry } from "../schema/runtime-schema.js";
import type { ItemMetadata, ItemStatus } from "../../types/index.js";
import { normalizeRawItemId } from "./id.js";
import { BUILTIN_ITEM_EXECUTION_ROLES, resolveTypeDefinition, type ItemTypeRegistry } from "./type-registry.js";
import { resolveCanonicalRelationshipKind } from "../../sdk/relationships.js";

import {
  isExternalDependencyReference,
  isExternalDependencySourceKind,
} from "./dependency-reference.js";
import { ownValue } from "../shared/primitives.js";

/** Resolve dispatch semantics once for SDK callers, honoring custom and extension type aliases before built-in defaults. */
export function resolveItemExecutionRole(type: string, registry?: ItemTypeRegistry): "agent" | "human" | "gate" {
  const definition = registry === undefined ? undefined : resolveTypeDefinition(type, registry);
  return definition?.execution_role ?? ownValue(BUILTIN_ITEM_EXECUTION_ROLES, type.trim().toLowerCase()) ?? "agent";
}

/** Dependency kind that marks "this item is blocked by the referenced item". */
const BLOCKED_BY_DEPENDENCY_KIND = "blocked_by";
/** Reverse dependency kind that marks "this item blocks the referenced item". */
const BLOCKS_DEPENDENCY_KIND = "blocks";
/** Built-in ordering kinds that must remain reachable by blocker resolution. */
export const ACTIONABILITY_ORDERING_KINDS = Object.freeze([
  BLOCKED_BY_DEPENDENCY_KIND,
  BLOCKS_DEPENDENCY_KIND,
]);
/** Retired placeholder that explicitly means an item has no active blocker. */
const NO_ACTIVE_BLOCKER_SENTINEL = "no-active-blocker";

/**
 * Normalizes an item id / parent reference / blocker id to its canonical
 * comparison key (trimmed, lowercased). pm ids are canonically lowercase, but
 * resolving case-insensitively — as {@link collectSubtreeIds} does — keeps a
 * hand-edited mixed-case reference from being silently treated as missing.
 */
function normalizeItemId(id: string): string {
  return id.trim().toLowerCase();
}

/** Build a collision-safe blocker key without normalizing external identity. */
function blockerReferenceKey(id: string, external: boolean): string {
  return external ? `external:${id}` : `local:${normalizeItemId(id)}`;
}

/** Collects the blocker item ids declared by an item: the legacy scalar `blocked_by` field plus every `blocked_by` dependency edge. Ids are trimmed, de-duplicated, and returned in stable lexicographic order. This is the single source of truth for "what must close before this item can proceed", shared by `pm next` readiness classification and the close-time auto-unblock sweep. */
export function collectBlockedByIds(
  item: Pick<ItemMetadata, "blocked_by" | "dependencies">,
): string[] {
  const ids = new Map<string, string>();
  const scalar =
    typeof item.blocked_by === "string" ? item.blocked_by.trim() : "";
  if (
    scalar.length > 0 &&
    normalizeItemId(scalar) !== NO_ACTIVE_BLOCKER_SENTINEL
  ) {
    const external = isExternalDependencyReference(scalar);
    ids.set(
      blockerReferenceKey(scalar, external),
      external ? scalar : normalizeItemId(scalar),
    );
  }
  for (const dependency of item.dependencies ?? []) {
    const dependencyId =
      typeof dependency.id === "string" ? dependency.id.trim() : "";
    if (
      resolveCanonicalRelationshipKind(dependency.kind) === BLOCKED_BY_DEPENDENCY_KIND &&
      dependencyId.length > 0 &&
      normalizeItemId(dependencyId) !== NO_ACTIVE_BLOCKER_SENTINEL
    ) {
      const external =
        isExternalDependencyReference(dependencyId) ||
        isExternalDependencySourceKind(dependency.source_kind);
      ids.set(
        blockerReferenceKey(dependencyId, external),
        external
          ? dependencyId
          : normalizeItemId(dependencyId),
      );
    }
  }
  return [...ids.values()].sort((left, right) => left.localeCompare(right));
}

/** The stored item each id, and each end of an id after a dash, names; null when it could name several. */
function indexIdSpellings(itemIds: readonly string[]): Map<string, string | null> {
  const spellings = new Map<string, string | null>();
  for (const itemId of itemIds) {
    const parts = normalizeRawItemId(itemId).split("-");
    for (let first = 0; first < parts.length; first += 1) {
      const spelling = parts.slice(first).join("-");
      spellings.set(spelling, spellings.has(spelling) ? null : itemId);
    }
  }
  return spellings;
}

/**
 * True when the scalar only repeats, without the prefix, an item that one of the item's own local rows names in full.
 * `--blocked-by 1234` stores that text beside the row for `pm-1234`; no item has the id `1234`, so the text alone would
 * block for good (pm-ahymte). It gives way only when that item is the one stored item in the tracker the text could name, under
 * any prefix or none, and carries the item's own prefix; in every other case it keeps blocking.
 */
function scalarRepeatsRow(item: ItemMetadata, itemId: string, spellings: ReadonlyMap<string, string | null>): boolean {
  if (typeof item.blocked_by !== "string") return false;
  const short = normalizeRawItemId(item.blocked_by);
  const named = spellings.get(short);
  if (typeof named !== "string") return false;
  const prefix = named.slice(0, -short.length);
  const localRows = (item.dependencies ?? []).filter((row) => !isExternalDependencySourceKind(row.source_kind));
  return itemId.startsWith(prefix) && !short.startsWith(prefix) && collectBlockedByIds({ dependencies: localRows }).includes(named);
}

/** Every item's own blockers, by normalized item id. */
function indexDeclaredBlockers(corpus: readonly ItemMetadata[]): Map<string, Set<string>> {
  const items = corpus.map((item) => [normalizeItemId(item.id), item] as const).filter(([itemId]) => itemId.length > 0);
  const spellings = indexIdSpellings(items.map(([itemId]) => itemId));
  return new Map(items.map(([itemId, item]) => [
    itemId,
    new Set(collectBlockedByIds(scalarRepeatsRow(item, itemId, spellings) ? { dependencies: item.dependencies } : item)),
  ]));
}

/** Build every forward and reverse blocker set in one corpus pass. */
export function indexBlockedByIds(
  corpus: readonly ItemMetadata[],
): Map<string, string[]> {
  const idsByItem = indexDeclaredBlockers(corpus);
  for (const candidate of corpus) {
    const candidateId = normalizeItemId(candidate.id);
    if (candidateId.length === 0) continue;
    for (const dependency of candidate.dependencies ?? []) {
      // A global or external blocks row names an item in another workspace even
      // when its id matches a local one, so only local rows are local blockers:
      // the same predicate collectBlockedByIds applies to blocked_by rows (GH-1812).
      const targetId =
        resolveCanonicalRelationshipKind(dependency.kind) === BLOCKS_DEPENDENCY_KIND &&
        typeof dependency.id === "string" &&
        !isExternalDependencySourceKind(dependency.source_kind)
          ? normalizeItemId(dependency.id)
          : "";
      if (targetId.length === 0 || targetId === NO_ACTIVE_BLOCKER_SENTINEL) {
        continue;
      }
      const blockerIds = idsByItem.get(targetId) ?? new Set<string>();
      blockerIds.add(candidateId);
      idsByItem.set(targetId, blockerIds);
    }
  }
  return new Map(
    [...idsByItem].map(([itemId, blockerIds]) => [
      itemId,
      [...blockerIds].sort((left, right) => left.localeCompare(right)),
    ]),
  );
}

/** Collect blockers from both an item's forward declarations and corpus-level reverse `blocks` edges. */
export function collectBlockedByIdsFromCorpus(
  item: ItemMetadata,
  corpus: readonly ItemMetadata[],
): string[] {
  const itemId = normalizeItemId(item.id);
  return itemId.length > 0
    ? (indexBlockedByIds(corpus).get(itemId) ?? collectBlockedByIds(item))
    : collectBlockedByIds(item);
}

/** A blocker reference resolved against the corpus and annotated with its state. */
export interface ResolvedBlocker {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports title for this contract. */
  title: string | null;
  /** Lifecycle state reported for status. */
  status: ItemStatus | null;
  /** True when the blocker no longer gates work because the referenced item is terminal. */
  resolved: boolean;
  /** Whether this blocker is a cross-system locator requiring an external resolver. */
  external?: boolean;
  /** Last holder mutation timestamp, used as a conservative external-block staleness marker. */
  blocked_since?: string;
  /** Resolver identity when an integration resolved this external blocker; null means unverifiable. */
  resolver?: string | null;
}

/** Resolves an item's declared blockers against a corpus index, annotating each with the blocker's title/status and whether it still gates work. Unknown ids remain unresolved: silently treating a typo as satisfied would dispatch work whose prerequisite was never completed. Terminal referenced items alone are resolved. */
function resolveItemBlockersWithIndex(
  item: Pick<ItemMetadata, "blocked_by" | "dependencies"> &
    Partial<Pick<ItemMetadata, "id" | "updated_at">>,
  itemsById: Map<string, ItemMetadata>,
  statusRegistry: RuntimeStatusRegistry,
  blockerIdsByItem?: ReadonlyMap<string, readonly string[]>,
): ResolvedBlocker[] {
  const itemWithId = item as Partial<ItemMetadata>;
  const blockerIds =
    typeof itemWithId.id === "string"
      ? (blockerIdsByItem?.get(normalizeItemId(itemWithId.id)) ??
        collectBlockedByIdsFromCorpus(itemWithId as ItemMetadata, [
          ...itemsById.values(),
        ]))
      : collectBlockedByIds(item);
  const structuredExternalBlockerIds = new Set(
    (item.dependencies ?? [])
      .filter(
        (dependency) =>
          resolveCanonicalRelationshipKind(dependency.kind) === BLOCKED_BY_DEPENDENCY_KIND &&
          isExternalDependencySourceKind(dependency.source_kind) &&
          typeof dependency.id === "string" &&
          dependency.id.trim().length > 0,
      )
      .map((dependency) => blockerReferenceKey(dependency.id.trim(), true)),
  );
  return blockerIds.map((id) => {
    if (
      isExternalDependencyReference(id) ||
      structuredExternalBlockerIds.has(blockerReferenceKey(id, true))
    ) {
      return {
        id,
        title: null,
        status: null,
        resolved: false,
        external: true,
        ...(typeof item.updated_at === "string"
          ? { blocked_since: item.updated_at }
          : {}),
        resolver: null,
      };
    }
    const blocker = itemsById.get(normalizeItemId(id));
    if (!blocker) {
      return { id, title: null, status: null, resolved: false };
    }
    return {
      id,
      title: blocker.title,
      status: blocker.status,
      resolved: isTerminalStatus(blocker.status, statusRegistry),
    };
  });
}

/** Resolves an item's blockers against a corpus index with reverse `blocks` support. */
export function resolveItemBlockers(
  item: Pick<ItemMetadata, "blocked_by" | "dependencies"> &
    Partial<Pick<ItemMetadata, "id" | "updated_at">>,
  itemsById: Map<string, ItemMetadata>,
  statusRegistry: RuntimeStatusRegistry,
): ResolvedBlocker[] {
  return resolveItemBlockersWithIndex(item, itemsById, statusRegistry);
}

/**
 * Collects the normalized (trimmed, lowercased) ids of every corpus item that is
 * blocked under the single shared edge-aware definition: a non-terminal item
 * whose lifecycle status is a blocked status OR that has at least one open
 * blocker (a `blocked_by` reference whose target is non-terminal or unknown).
 *
 * This is the one source of truth GH-578 mandates across read surfaces —
 * `pm next`'s blocked companion, `pm context` summary counters, and
 * `pm list-blocked` all derive blocked-ness from this set so they can never
 * silently disagree while auto-unblock keeps status-blocked items rare.
 */
export function collectDependencyBlockedIds(
  corpus: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
): Set<string> {
  const itemsById = new Map<string, ItemMetadata>(
    corpus.map((item) => [normalizeItemId(item.id), item]),
  );
  const blockerIdsByItem = indexBlockedByIds(corpus);
  // Same candidate gate as computeActionabilityReport: active statuses plus
  // lifecycle-blocked statuses, so the two surfaces classify identically.
  const candidateStatuses = new Set([
    ...resolveActiveStatusSet(statusRegistry),
    ...statusRegistry.blocked_statuses,
  ]);
  const blocked = new Set<string>();
  for (const item of corpus) {
    const normalizedStatus = normalizeStatusForRegistry(
      item.status,
      statusRegistry,
    );
    if (!candidateStatuses.has(normalizedStatus)) continue;
    const lifecycleBlocked =
      statusRegistry.blocked_statuses.has(normalizedStatus);
    if (
      lifecycleBlocked ||
      resolveItemBlockersWithIndex(
        item,
        itemsById,
        statusRegistry,
        blockerIdsByItem,
      ).some((blocker) => !blocker.resolved)
    ) {
      blocked.add(normalizeItemId(item.id));
    }
  }
  return blocked;
}

/** A classified actionable item plus the context an agent needs to act on it. */
export interface ActionableEntry {
  /** Value that configures or reports item for this contract. */
  item: ItemMetadata;
  /** Blockers that still gate the item (resolved blockers are filtered out). */
  open_blockers: ResolvedBlocker[];
  /** Ids of non-terminal items whose `blocked_by` points at this item. */
  unblocks: string[];
}

/** Result of partitioning a candidate set into ready vs blocked leaf work. */
export interface ActionabilityReport {
  /** Active leaves with no open blockers — ready to work on now. */
  ready: ActionableEntry[];
  /** Active leaves with at least one open blocker — waiting to become ready. */
  blocked: ActionableEntry[];
  /** Active containers with unresolved descendants, including their blocker evidence. */
  containers: ActionableEntry[];
  /** Unblocked leaf work that requires a human decision. */
  decisions: ActionableEntry[];
  /** Unblocked leaf outcome gates held out of automatic dispatch. */
  gates: ActionableEntry[];
  /** Active candidates considered before the leaf/blocker split. */
  active_count: number;
  /** Active candidates skipped because they still have open descendants. */
  container_count: number;
}

/** Explicit dispatch opt-ins; dependency and lifecycle blocking always remain enforced. */
export interface ActionabilitySelectionOptions {
  /** Include human decision work in the executable selection. */
  includeDecisions?: boolean;
  /** Include outcome gates in the executable selection. */
  includeGates?: boolean;
  /** Include containers whose descendants are still unfinished. */
  includeContainers?: boolean;
}

/** Select dispatch candidates from a classified report while retaining held-out worklists. Ownership and ranking remain caller responsibilities. */
export function selectActionableEntries(
  report: ActionabilityReport,
  statusRegistry: RuntimeStatusRegistry,
  options: ActionabilitySelectionOptions = {},
  typeRegistry?: ItemTypeRegistry,
): Pick<ActionabilityReport, "ready" | "decisions" | "gates"> {
  const candidates = [...report.ready, ...report.decisions, ...report.gates];
  if (options.includeContainers === true) {
    candidates.push(...report.containers.filter((entry) => entry.open_blockers.length === 0 && !statusRegistry.blocked_statuses.has(normalizeStatusForRegistry(entry.item.status, statusRegistry))));
  }
  const selected: Pick<ActionabilityReport, "ready" | "decisions" | "gates"> = { ready: [], decisions: [], gates: [] };
  for (const entry of candidates) {
    const role = resolveItemExecutionRole(entry.item.type, typeRegistry);
    if (role === "human" && options.includeDecisions !== true) selected.decisions.push(entry);
    else if (role === "gate" && options.includeGates !== true) selected.gates.push(entry);
    else selected.ready.push(entry);
  }
  return selected;
}

/** Resolves the registry's active status set, falling back to just the canonical open status when a custom schema declares none — the same safety net `pm context` applies so the report never misclassifies every item as inactive. */
function resolveActiveStatusSet(
  statusRegistry: RuntimeStatusRegistry,
): Set<string> {
  /* c8 ignore start -- fallback applies only to custom schemas that intentionally define zero active statuses */
  return statusRegistry.active_statuses.size > 0
    ? statusRegistry.active_statuses
    : new Set<string>([statusRegistry.open_status]);
  /* c8 ignore stop */
}

/** Returns whether an item has any non-terminal descendant by walking the parent→children index depth-first, short-circuiting on the first one found. Such an item is a container (its real work lives in its children), so `pm next` skips it and recommends a leaf instead. Cycle-safe via a visited set. */
function hasOpenDescendant(
  rootId: string,
  childrenByParent: Map<string, ItemMetadata[]>,
  statusRegistry: RuntimeStatusRegistry,
): boolean {
  const stack = [normalizeItemId(rootId)];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop() as string;
    /* c8 ignore start -- defensive cycle-guard: unreachable for active roots (an open child returns before any node is revisited, and single-parent graphs cannot form a root-reachable cycle excluding the root), retained for safety */
    if (visited.has(current)) continue;
    /* c8 ignore stop */
    visited.add(current);
    for (const child of childrenByParent.get(current) ?? []) {
      if (!isTerminalStatus(child.status, statusRegistry)) {
        return true;
      }
      stack.push(normalizeItemId(child.id));
    }
  }
  return false;
}

/** Indexes the corpus into a by-id map, a parent→children map, and a reverse blocker map (blocker id → ids of items it blocks). Built once per report so blocker resolution, descendant counting, and downstream "unblocks" lookups share the same passes over the corpus. */
function indexCorpus(corpus: ItemMetadata[]): {
  itemsById: Map<string, ItemMetadata>;
  childrenByParent: Map<string, ItemMetadata[]>;
  blockedByReverse: Map<string, string[]>;
  blockerIdsByItem: Map<string, string[]>;
} {
  const itemsById = new Map<string, ItemMetadata>();
  const childrenByParent = new Map<string, ItemMetadata[]>();
  const blockedByReverse = new Map<string, string[]>();
  const blockerIdsByItem = indexBlockedByIds(corpus);
  for (const item of corpus) {
    // Index keys are normalized (lowercased) for case-insensitive resolution;
    // stored values keep the item's original-case id for display.
    itemsById.set(normalizeItemId(item.id), item);
    const parent = typeof item.parent === "string" ? item.parent.trim() : "";
    if (parent.length > 0) {
      const parentKey = normalizeItemId(parent);
      const siblings = childrenByParent.get(parentKey) ?? [];
      siblings.push(item);
      childrenByParent.set(parentKey, siblings);
    }
    for (const blockerId of blockerIdsByItem.get(normalizeItemId(item.id))!) {
      const blockerKey = normalizeItemId(blockerId);
      const dependents = blockedByReverse.get(blockerKey) ?? [];
      dependents.push(item.id);
      blockedByReverse.set(blockerKey, dependents);
    }
  }
  return { itemsById, childrenByParent, blockedByReverse, blockerIdsByItem };
}

/**
 * Partitions a candidate set into ready vs blocked leaf work using the corpus to
 * resolve blockers, descendants, and downstream dependents.
 *
 * An item qualifies when its status is active. Containers — items with at least
 * one non-terminal descendant — are excluded from both lists because the real
 * work is the leaf beneath them. A leaf with no open blockers is READY; a leaf
 * with one or more open blockers is BLOCKED, annotated with the unresolved
 * blockers and the non-terminal items it would unblock. Returned lists preserve
 * the candidate order so the caller can apply its own ranking.
 */
export function computeActionabilityReport(
  candidates: ItemMetadata[],
  corpus: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
  typeRegistry?: ItemTypeRegistry,
): ActionabilityReport {
  const { itemsById, childrenByParent, blockedByReverse, blockerIdsByItem } =
    indexCorpus(corpus);
  const activeStatuses = new Set([
    ...resolveActiveStatusSet(statusRegistry),
    ...statusRegistry.blocked_statuses,
  ]);
  // Ids of corpus items still in flight, used to keep only the non-terminal
  // dependents in each item's downstream "unblocks" list.
  const nonTerminalIds = new Set(
    corpus
      .filter((entry) => !isTerminalStatus(entry.status, statusRegistry))
      .map((entry) => normalizeItemId(entry.id)),
  );
  const ready: ActionableEntry[] = [];
  const blocked: ActionableEntry[] = [];
  const containers: ActionableEntry[] = [];
  const decisions: ActionableEntry[] = [];
  const gates: ActionableEntry[] = [];
  let activeCount = 0;
  for (const item of candidates) {
    if (
      !activeStatuses.has(
        normalizeStatusForRegistry(item.status, statusRegistry),
      )
    )
      continue;
    activeCount += 1;
    const openBlockers = resolveItemBlockersWithIndex(
      item,
      itemsById,
      statusRegistry,
      blockerIdsByItem,
    ).filter((blocker) => !blocker.resolved);
    const unblocks = (blockedByReverse.get(normalizeItemId(item.id)) ?? [])
      .filter((dependentId) => nonTerminalIds.has(normalizeItemId(dependentId)))
      .sort((left, right) => left.localeCompare(right));
    const entry: ActionableEntry = {
      item,
      open_blockers: openBlockers,
      unblocks,
    };
    if (hasOpenDescendant(item.id, childrenByParent, statusRegistry)) {
      containers.push(entry);
      continue;
    }
    const lifecycleBlocked = statusRegistry.blocked_statuses.has(
      normalizeStatusForRegistry(item.status, statusRegistry),
    );
    if (openBlockers.length === 0 && !lifecycleBlocked) {
      const role = resolveItemExecutionRole(item.type, typeRegistry);
      if (role === "human") decisions.push(entry);
      else if (role === "gate") gates.push(entry);
      else ready.push(entry);
    } else {
      blocked.push(entry);
    }
  }
  return {
    ready,
    blocked,
    containers,
    decisions,
    gates,
    active_count: activeCount,
    container_count: containers.length,
  };
}
