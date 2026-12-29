/**
 * @module sdk/lifecycle/dependency-additions
 *
 * Adds relations to an item without storing one twice (GH-1928). pm names its
 * own source on a row when the caller gives none, and that name tells which
 * command wrote it, so it never makes a second relation. A source the caller
 * states does: such rows stand beside the others, one per author and date.
 */
import { dependencyProvenanceKey, dependencyTargetKey, isBlockedByScalarSourceKind, isExternalDependencyReference, statedDependencySourceKind } from "../../core/item/dependency-reference.js";
import type { Dependency } from "../../types/index.js";
import { resolveCanonicalRelationshipKind } from "../relationships.js";

/** The kind that a stored spelling, such as the older `depends_on`, stands for. */
export function storedRelationKind({ kind }: Pick<Dependency, "kind">): string {
  return resolveCanonicalRelationshipKind(kind) ?? kind;
}

/** Whether a stored row names the stated target. A foreign id is found in any case, a locator such as a URL only in its own. */
export function namesTarget(row: Dependency, stated: Pick<Dependency, "id" | "source_kind">): boolean {
  const [stored, wanted] = [row, stated].map(({ id, source_kind }) => dependencyTargetKey(id, source_kind)) as [string, string];
  return stored === wanted || (!isExternalDependencyReference(row.id) && stored.toLowerCase() === wanted.toLowerCase());
}

/** One row while the relations of a request are merged. */
interface RelationSlot {
  /** The row as it will be stored. */
  row: Dependency;
  /** Whether the item held the row before this request. */
  isStored: boolean;
  /** Its place among all rows of the item. */
  position: number;
}

/**
 * The one row of a relation without a stated source: the first stored row, with
 * its author and date. When the blocked_by scalar wrote it, it takes the source
 * of a row that states the relation by itself, so clearing the scalar later
 * does not remove a blocker that was also stated that way.
 */
function mergedRow([first, ...repeats]: readonly [Dependency, ...Dependency[]], addition: Dependency): Dependency {
  const independent = [...repeats, addition].find((row) => !isBlockedByScalarSourceKind(row.source_kind));
  return isBlockedByScalarSourceKind(first.source_kind) && independent !== undefined ? { ...first, source_kind: independent.source_kind } : first;
}

/** The first of each group of rows with the same kind, the same spelling of the target and the same source, author and date. */
function withoutExactRepeats(slots: readonly RelationSlot[]): Set<RelationSlot> {
  const seen = new Map<string, RelationSlot>();
  for (const slot of slots) {
    const key = `${dependencyTargetKey(slot.row.id, slot.row.source_kind)}\u0000${dependencyProvenanceKey(slot.row)}`;
    if (!seen.has(key)) seen.set(key, slot);
  }
  return new Set(seen.values());
}

/**
 * The rows after one addition that states its source. It adds nothing when a
 * stored row has the same kind, target and source, also under an older spelling
 * of the kind. Rows of one request stay apart when they also state another
 * author or date. Exact repeats go.
 */
function addSourcedDependency(slots: readonly RelationSlot[], addition: RelationSlot, isSameRelation: (slot: RelationSlot) => boolean): RelationSlot[] {
  const next = slots.some((slot) => slot.isStored && isSameRelation(slot)) ? slots : [...slots, addition];
  const kept = withoutExactRepeats(next.filter(isSameRelation));
  return next.filter((slot) => kept.has(slot) || !isSameRelation(slot));
}

/**
 * The rows after one addition, given the rows with its kind and, without case,
 * its target. An addition that repeats a stored relation adds nothing and
 * removes stored repeats of it, so a repeated request writes nothing. Without a
 * source of its own the addition finds a stored relation under any source and
 * any spelling of its kind.
 */
function addDependency(slots: readonly RelationSlot[], addition: RelationSlot): RelationSlot[] {
  const source = statedDependencySourceKind(addition.row.source_kind);
  const isSameTarget = ({ row }: RelationSlot): boolean => namesTarget(row, addition.row);
  const isSameRelation = (slot: RelationSlot): boolean => isSameTarget(slot) && statedDependencySourceKind(slot.row.source_kind) === source;
  if (source !== undefined) return addSourcedDependency(slots, addition, isSameRelation);
  const [first, ...repeats] = slots.filter(isSameRelation);
  if (first === undefined) return slots.some((slot) => slot.isStored && isSameTarget(slot)) ? [...slots] : [...slots, addition];
  const merged = { ...first, row: mergedRow([first.row, ...repeats.map(({ row }) => row)], addition.row) };
  return slots.flatMap((slot) => (slot === first ? [merged] : isSameRelation(slot) ? [] : [slot]));
}

/** The rows of an item after a request, and the additions of the request that no other row covered. */
export interface MergedDependencies {
  /** All rows in their order, new ones last. */
  rows: Dependency[];
  /** The additions that gave a row of their own, as the caller stated them. */
  added: Dependency[];
}

/**
 * Add the relations of one request in order to the stored ones. Each addition
 * is compared only with rows of its own kind and target, so the work grows with
 * the number of rows and not with its square.
 */
export function mergeDependencies(current: readonly Dependency[], additions: readonly Dependency[]): MergedDependencies {
  if (additions.length === 0) return { rows: [...current], added: [] };
  const relations = new Map<string, RelationSlot[]>();
  const relationKey = (row: Dependency): string => `${storedRelationKind(row)}\u0000${dependencyTargetKey(row.id, row.source_kind).toLowerCase()}`;
  for (const [position, row] of current.entries()) {
    const key = relationKey(row);
    const slots = relations.get(key) ?? [];
    slots.push({ row, isStored: true, position });
    relations.set(key, slots);
  }
  const added: Dependency[] = [];
  for (const [index, row] of additions.entries()) {
    const key = relationKey(row);
    const addition = { row, isStored: false, position: current.length + index };
    const next = addDependency(relations.get(key) ?? [], addition);
    if (next.includes(addition)) added.push(row);
    relations.set(key, next);
  }
  const rows = [...relations.values()].flat().sort((left, right) => left.position - right.position).map(({ row }) => row);
  return { rows, added };
}

/** The rows of an item after the relations of one request are added to the stored ones. */
export function addDependencies(current: readonly Dependency[], additions: readonly Dependency[]): Dependency[] {
  return mergeDependencies(current, additions).rows;
}
