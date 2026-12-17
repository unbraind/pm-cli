/**
 * Internal markers shared by the health check and its assurance adapter.
 *
 * @module
 */

/**
 * Internal marker on `runHealth` options: run every check as `full` does, but
 * judge provenance over the bounded history prefix. Assurance measurements read
 * health fields that never need the complete scan, so their gates do not wait
 * on it (CodeRabbit review of PR #1869). It is not a public option: `pm health
 * --full` and an SDK caller's `full` keep the complete scan.
 */
export const HEALTH_BOUNDED_PROVENANCE_SCAN = Symbol.for("pm.healthBoundedProvenanceScan");

/**
 * Mark `runHealth` options so a `full` run keeps the bounded provenance prefix.
 * Internal callers that read other checks (assurance measurements, merge
 * reconciliation's integrity counts) use it so they never pay the complete
 * history scan (CodeRabbit review of PR #1869).
 *
 * @param options - The options to mark; they are returned, marked.
 * @returns The same options object.
 */
export function withBoundedProvenanceScan<Options extends object>(options: Options): Options {
  Reflect.set(options, HEALTH_BOUNDED_PROVENANCE_SCAN, true);
  return options;
}
