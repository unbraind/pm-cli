/**
 * @module sdk/lifecycle/dependency-additions
 *
 * Adds relations to an item without storing one twice (GH-1928). pm names its
 * own source on a row when the caller gives none, and that name tells which
 * command wrote it, so it never makes a second relation. A source the caller
 * states does: such rows stand beside the others, one per author and date.
 */
import { dependencyProvenanceKey, dependencyTargetKey, isExternalDependencyReference, statedDependencySourceKind } from "../../core/item/dependency-reference.js";
import type { Dependency } from "../../types/index.js";
import { resolveCanonicalRelationshipKind } from "../relationships.js";

/** Rows a `--blocked-by` scalar write derives. Clearing the scalar removes them, so they are no relation of their own. */
export const SCALAR_DERIVED_BLOCKED_BY_SOURCE_KINDS: ReadonlySet<string> = new Set(["cli:create:blocked_by", "cli:update:blocked_by"]);

/** The kind that a stored spelling, such as the older `depends_on`, stands for. */
function canonicalKind({ kind }: Dependency): string {
  return resolveCanonicalRelationshipKind(kind) ?? kind;
}

/** Whether two rows name one target with one kind. A foreign id is found in any case, a locator such as a URL only in its own. */
function sameTarget(left: Dependency, right: Dependency): boolean {
  const [stored, stated] = [left, right].map(({ id, source_kind }) => dependencyTargetKey(id, source_kind)) as [string, string];
  return canonicalKind(left) === canonicalKind(right) && (stored === stated || (!isExternalDependencyReference(left.id) && stored.toLowerCase() === stated.toLowerCase()));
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
  const independent = [...stored, addition].find((row) => !derivesFromScalar(row));
  return derivesFromScalar(first) && independent !== undefined ? { ...first, source_kind: independent.source_kind } : first;
}

/** The first of each group of rows with the same spelling of kind and target and the same source, author and date. */
function distinctRows(rows: readonly Dependency[]): Set<Dependency> {
  const seen = new Map<string, Dependency>();
  for (const row of rows) {
    const key = `${row.kind}\u0000${dependencyTargetKey(row.id, row.source_kind)}\u0000${dependencyProvenanceKey(row)}`;
    if (!seen.has(key)) seen.set(key, row);
  }
  return new Set(seen.values());
}

/**
 * The rows after one addition that states its source. It adds nothing when a
 * stored row has the same kind, target and source. Rows of one request stay
 * apart when they also state another author or date. Exact repeats go.
 */
function addSourcedDependency(rows: readonly Dependency[], addition: Dependency, stored: ReadonlySet<Dependency>, isSameRelation: (row: Dependency) => boolean): Dependency[] {
  const isStored = rows.some((row) => stored.has(row) && row.kind === addition.kind && isSameRelation(row));
  const next = isStored ? rows : [...rows, addition];
  const kept = distinctRows(next.filter(isSameRelation));
  return next.filter((row) => kept.has(row) || !isSameRelation(row));
}

/**
 * The rows after one addition. An addition that repeats a stored relation adds
 * nothing and removes stored repeats of it; every other row keeps its place, so
 * a repeated request writes nothing. Without a source of its own the addition
 * finds a stored relation under any source and any spelling of its kind.
 */
function addDependency(rows: readonly Dependency[], addition: Dependency, stored: ReadonlySet<Dependency>): Dependency[] {
  const source = statedDependencySourceKind(addition.source_kind);
  const isSameRelation = (row: Dependency): boolean => sameTarget(row, addition) && statedDependencySourceKind(row.source_kind) === source;
  if (source !== undefined) return addSourcedDependency(rows, addition, stored, isSameRelation);
  const [first, ...repeats] = rows.filter(isSameRelation);
  if (first === undefined) return rows.some((row) => stored.has(row) && sameTarget(row, addition)) ? [...rows] : [...rows, addition];
  const merged = mergedRow([first, ...repeats], addition);
  return rows.flatMap((row) => (row === first ? [merged] : isSameRelation(row) ? [] : [row]));
}

/** Add the relations of one request in order to the stored ones. */
export function addDependencies(current: readonly Dependency[], additions: readonly Dependency[]): Dependency[] {
  const stored = new Set(current);
  return additions.reduce<Dependency[]>((rows, addition) => addDependency(rows, addition, stored), [...current]);
}
