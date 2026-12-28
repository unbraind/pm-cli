/**
 * @module sdk/lifecycle/dependency-additions
 *
 * Adds relations to an item without storing one twice (GH-1928). pm names its
 * own source on a row when the caller gives none, and that name tells which
 * command wrote it, so it never makes a second relation. A source the caller
 * states does: such rows stand beside the others, one per author and date.
 */
import { dependencyProvenanceKey, dependencyTargetKey, statedDependencySourceKind } from "../../core/item/dependency-reference.js";
import type { Dependency } from "../../types/index.js";

/** Rows a `--blocked-by` scalar write derives. Clearing the scalar removes them, so they are no relation of their own. */
export const SCALAR_DERIVED_BLOCKED_BY_SOURCE_KINDS: ReadonlySet<string> = new Set(["cli:create:blocked_by", "cli:update:blocked_by"]);

/** Whether two rows name one target with one kind. */
function sameTarget(left: Dependency, right: Dependency): boolean {
  return left.kind === right.kind && dependencyTargetKey(left.id, left.source_kind) === dependencyTargetKey(right.id, right.source_kind);
}

/** Whether clearing the blocked_by scalar may remove this row, because the scalar wrote it. */
function derivesFromScalar(row: Dependency): boolean {
  return SCALAR_DERIVED_BLOCKED_BY_SOURCE_KINDS.has(row.source_kind?.trim().toLowerCase() ?? "");
}

/**
 * The one row of a relation without a stated source: the first stored row, with
 * its author and date. When the blocked_by scalar wrote it, it takes the source
 * of a row that states the relation by itself, so clearing the scalar later
 * does not remove a blocker that was also stated that way.
 */
function mergedRow(stored: readonly [Dependency, ...Dependency[]], addition: Dependency): Dependency {
  const [first] = stored;
  return derivesFromScalar(first) ? { ...first, source_kind: (stored.find((row) => !derivesFromScalar(row)) ?? addition).source_kind } : first;
}

/** The first of each group of rows that also share their author and date. */
function distinctRows(stored: readonly Dependency[]): Dependency[] {
  const seen = new Set<string>();
  return stored.filter((row) => {
    const key = dependencyProvenanceKey(row);
    return !seen.has(key) && seen.add(key);
  });
}

/**
 * The rows after one addition. An addition that repeats a stored relation adds
 * nothing and removes stored repeats of it. Without a source of its own it
 * finds a stored relation under any source. Rows of one request that state a
 * source stay apart when they also state another author or date.
 */
function addDependency(rows: readonly Dependency[], addition: Dependency, stored: ReadonlySet<Dependency>): Dependency[] {
  const source = statedDependencySourceKind(addition.source_kind);
  const isSameRelation = (row: Dependency): boolean => sameTarget(row, addition) && statedDependencySourceKind(row.source_kind) === source;
  const [first, ...repeats] = rows.filter(isSameRelation);
  if (first === undefined) {
    const isStored = source === undefined && rows.some((row) => stored.has(row) && sameTarget(row, addition));
    return isStored ? [...rows] : [...rows, addition];
  }
  const stated = stored.has(first) ? [first, ...repeats] : [first, ...repeats, addition];
  const kept = source === undefined ? [mergedRow([first, ...repeats], addition)] : distinctRows(stated);
  return rows.flatMap((row) => (row === first ? kept : isSameRelation(row) ? [] : [row]));
}

/** Add the relations of one request in order to the stored ones. */
export function addDependencies(current: readonly Dependency[], additions: readonly Dependency[]): Dependency[] {
  const stored = new Set(current);
  return additions.reduce<Dependency[]>((rows, addition) => addDependency(rows, addition, stored), [...current]);
}
