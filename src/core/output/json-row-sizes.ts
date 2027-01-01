/**
 * @module core/output/json-row-sizes
 *
 * Measures the JSON of a large result without writing it again each time (pm-gh1966).
 * While a result is fitted to a budget, pm measures it once for every candidate and
 * again until the receipt inside it states its own size. Between these passes only the
 * envelope and the number of rows change, so each row is written once, and every pass
 * adds its size to the one of the envelope. The sum is exactly the length of the text.
 */
/** Shorter lists are written with the envelope. */
const MIN_SIZED_ROWS = 16;

/** How a text is laid out: with two blanks for each level, or on one line. */
export type JsonLayout = "indented" | "compact";

/** How `JSON.stringify` writes half of a surrogate pair. Behind an escaped backslash the same letters are text. */
const LONE_SURROGATE_ESCAPE = /(?<!\\)(?:\\\\)*\\ud[89a-f]/u;

/** Length of the text of one row, and the line breaks in it, each of which is indented once more in a list. */
interface RowSize {
  bytes: number;
  breaks: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Write a value only to measure it. The delivered output is refused for text that is no valid Unicode, and nothing can
 * be measured for a value JSON leaves out, so both throw here.
 */
function write(value: unknown, layout: JsonLayout): string {
  const text = JSON.stringify(value, null, layout === "indented" ? 2 : undefined) as string | undefined;
  if (text === undefined || LONE_SURROGATE_ESCAPE.test(text)) throw new TypeError("The value has no JSON text that is delivered.");
  return text;
}

/** Number of line breaks in a text. */
function countBreaks(text: string): number {
  let breaks = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) breaks += 1;
  return breaks;
}

/** Row sizes of one result while it is fitted to a budget. A row that changes has to be forgotten. */
export class JsonRowSizes {
  #sizes = new Map<JsonLayout, WeakMap<object, RowSize>>();

  /** Forget every size, because something inside a row was cut. */
  forget(): void {
    this.#sizes.clear();
  }

  #sizeOf(row: Record<string, unknown>, layout: JsonLayout): RowSize {
    let sizes = this.#sizes.get(layout);
    if (sizes === undefined) this.#sizes.set(layout, (sizes = new WeakMap()));
    let size = sizes.get(row);
    if (size === undefined) {
      const text = write(row, layout);
      size = { bytes: Buffer.byteLength(text, "utf8"), breaks: layout === "indented" ? countBreaks(text) : 0 };
      sizes.set(row, size);
    }
    return size;
  }

  /** Length of the text of a result in bytes. */
  measure(result: Record<string, unknown>, layout: JsonLayout): number {
    const envelope = { ...result };
    let bytes = 0;
    for (const [key, rows] of Object.entries(result)) {
      if (!Array.isArray(rows) || rows.length < MIN_SIZED_ROWS || !rows.every(isRecord)) continue;
      // The envelope holds an empty list in place of this one, whose two brackets are counted there.
      envelope[key] = [];
      // One comma between two rows. Indented, each row starts on a line of its own, four blanks in, and the closing
      // bracket on another one, two blanks in.
      bytes += rows.length - 1 + (layout === "indented" ? rows.length * 5 + 3 : 0);
      for (const row of rows) {
        const size = this.#sizeOf(row, layout);
        bytes += size.bytes + size.breaks * 4;
      }
    }
    return bytes + Buffer.byteLength(write(envelope, layout), "utf8");
  }
}
