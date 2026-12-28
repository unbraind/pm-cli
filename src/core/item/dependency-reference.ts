/**
 * @module core/item/dependency-reference
 *
 * Classifies dependency locators that intentionally resolve outside the local
 * tracker so scheduling and graph governance do not confuse them with typos.
 */

/** Return whether a dependency target is an explicit cross-system locator rather than a local pm item id. */
export function isExternalDependencyReference(
  target: string | undefined,
): boolean {
  const normalized = target?.trim() ?? "";
  return (
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(normalized) ||
    /^(?:github|gitlab|jira|linear):/iu.test(normalized)
  );
}

/** Return whether dependency provenance explicitly places a target outside the local workspace. */
export function isExternalDependencySourceKind(
  sourceKind: string | undefined,
): boolean {
  const normalized = sourceKind?.trim().toLowerCase();
  return normalized === "global" || normalized === "external";
}

/**
 * Identity of a relation target. The id of an item is compared without case, in
 * this workspace and in another one, which is never the same item. A locator
 * such as a URL keeps its case.
 */
export function dependencyTargetKey(target: string, sourceKind?: string): string {
  const id = target.trim();
  if (isExternalDependencyReference(id)) return `external\u0000${id}`;
  return `${isExternalDependencySourceKind(sourceKind) ? "external" : "local"}\u0000${id.toLowerCase()}`;
}

/** Sources pm names itself when the caller gives none. They tell which command wrote the row. */
const UNSTATED_DEPENDENCY_SOURCE_KINDS: ReadonlySet<string> = new Set([
  "",
  "cli:create:blocked_by",
  "cli:create:dep",
  "cli:update:blocked_by",
  "cli:update:dep",
]);

/**
 * The source a caller stated for a relation, compared without case, or
 * `undefined` for a row that names none or one of pm's own. Rows that differ
 * only in an unstated source are one relation (GH-1928).
 */
export function statedDependencySourceKind(sourceKind: unknown): string | undefined {
  const normalized = typeof sourceKind === "string" ? sourceKind.trim().toLowerCase() : "";
  return UNSTATED_DEPENDENCY_SOURCE_KINDS.has(normalized) ? undefined : normalized;
}

/** What tells rows with a stated source apart: the source, the author and the creation instant. */
export function dependencyProvenanceKey(row: { source_kind?: unknown; author?: unknown; created_at?: unknown }): string {
  const [source, author, createdAt] = [row.source_kind, row.author, row.created_at].map((value) => (typeof value === "string" ? value.trim() : ""));
  const instant = Date.parse(createdAt!);
  return [source!.toLowerCase(), author!.toLowerCase(), Number.isFinite(instant) ? new Date(instant).toISOString() : createdAt].join("\u0000");
}
