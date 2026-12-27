/**
 * @module core/shared/own-copy
 *
 * Copies plain JSON values, so that a caller owns what it is given while the
 * process keeps the original for later reads.
 */

/**
 * Copy a JSON value with everything in it. A listing of several thousand items
 * copies each of them, so this keeps to what JSON holds, which takes about a
 * quarter of the time of a `structuredClone`.
 */
export function ownCopy<T extends object>(value: T): T {
  const copy = (Array.isArray(value) ? [...(value as unknown[])] : { ...value }) as Record<string, unknown>;
  for (const key of Object.keys(copy)) {
    const member = copy[key];
    if (typeof member === "object" && member !== null) copy[key] = ownCopy(member);
  }
  return copy as T;
}
