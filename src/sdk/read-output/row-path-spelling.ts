/**
 * @module sdk/read-output/row-path-spelling
 *
 * The one spelling every reader of a declared row path compares: an array
 * index in canonical decimal form (`00` reads row 0), every other segment as
 * declared, so an object map's literal `"00"` key stays distinct. Declared
 * row paths and the include selectors matched against them are spelled with
 * it alike (Codex review rounds 26 and 27, Greptile review of PR #1869).
 * Kept free of imports so the row layer and the contracts can both read it.
 */

/**
 * Spell a row path as the row lookup resolves it against `result`. Only a
 * path with a padded index reads the page, and only the owners before its last
 * padded index: nothing past it changes the spelling.
 */
export function canonicalReadOutputRowPath(result: Record<string, unknown>, rowPath: string): string {
  const segments = rowPath.split(".");
  let last = -1;
  for (const [index, segment] of segments.entries()) if (/^0\d/u.test(segment)) last = index;
  let value: unknown = result;
  for (let index = 0; index <= last; index += 1) {
    if (Array.isArray(value)) {
      if (!/^\d+$/u.test(segments[index]!)) break;
      segments[index] = String(Number(segments[index]));
    } else if (value === null || typeof value !== "object") {
      break;
    }
    if (index < last) value = (value as Record<string, unknown>)[segments[index]!];
  }
  return segments.join(".");
}
