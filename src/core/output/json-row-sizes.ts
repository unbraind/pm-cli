/**
 * @module core/output/json-row-sizes
 *
 * Measures the JSON of a large result without writing it again each time (pm-gh1966).
 * While a result is fitted to a budget, pm measures it once for every candidate and
 * again until the receipt inside it states its own size. Between these passes only the
 * envelope and the number of rows change, so each row is written once, and every pass
 * adds its size to the one of the envelope. The sum is exactly the length of the text.
 *
 * That holds for plain data only. A value that converts itself, is computed when it is
 * read, or is shared with the envelope can have another text the next time, so a result
 * with one is not measured here and its caller writes it in full.
 */
import { types } from "node:util";

/** Shorter lists are written with the envelope: writing them again costs less than keeping their sizes. */
export const MIN_SIZED_ROWS = 200;

/** How a text is laid out: with two blanks for each level, or on one line. */
export type JsonLayout = "indented" | "compact";

/** Length of the text of one row, and the line breaks in it, each of which is indented once more in a list. */
interface RowSize {
  bytes: number;
  breaks: number;
}

/** Whether a text is valid Unicode. The delivered output is refused otherwise, with the place of the text. */
const isWellFormed = (text: string): boolean => (text as string & { isWellFormed: () => boolean }).isWellFormed();

/** Whether an object is a list or a record of its own fields, which nothing converts on the way to JSON. */
function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  const isList = Array.isArray(value);
  return (isList ? prototype === Array.prototype : prototype === Object.prototype || prototype === null)
    && !("toJSON" in value) && !types.isProxy(value) && (!isList || Object.keys(value).length === value.length);
}

/** Whether a value is plain data, so that it has the same text each time, and holds none of the shared objects. */
function isPlainData(value: unknown, shared: ReadonlySet<unknown>): boolean {
  if (typeof value === "string") return isWellFormed(value);
  if (value === null || typeof value !== "object") return true;
  if (shared.has(value) || !isPlainObject(value)) return false;
  return Object.keys(value).every((key) => {
    const field = Object.getOwnPropertyDescriptor(value, key)!;
    return isWellFormed(key) && field.get === undefined && isPlainData(field.value, shared);
  });
}

/** Number of line breaks in a text. */
function countBreaks(text: string): number {
  let breaks = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) breaks += 1;
  return breaks;
}

const write = (value: unknown, layout: JsonLayout): string => JSON.stringify(value, null, layout === "indented" ? 2 : undefined);

/** Row sizes of one result while it is fitted to a budget. A row that changes has to be forgotten. */
export class JsonRowSizes {
  #sizes = new Map<JsonLayout, WeakMap<object, RowSize>>();

  /** Forget every size, because something inside a row was cut. */
  forget(): void {
    this.#sizes.clear();
  }

  /** Size of a row; undefined when it is no record of plain data. */
  #sizeOf(row: unknown, layout: JsonLayout, shared: ReadonlySet<unknown>): RowSize | undefined {
    if (row === null || typeof row !== "object") return undefined;
    let sizes = this.#sizes.get(layout);
    if (sizes === undefined) this.#sizes.set(layout, (sizes = new WeakMap()));
    let size = sizes.get(row);
    if (size === undefined) {
      if (!isPlainData(row, shared)) return undefined;
      const text = write(row, layout);
      size = { bytes: Buffer.byteLength(text, "utf8"), breaks: layout === "indented" ? countBreaks(text) : 0 };
      sizes.set(row, size);
    }
    return size;
  }

  /**
   * Length of the text of a result in bytes; undefined when it has no long list, or anything in it is no plain data.
   * What the envelope holds can change between two passes, so a row that shares one of its objects is not sized.
   */
  measure(result: Record<string, unknown>, layoutOf: (result: Record<string, unknown>) => JsonLayout): number | undefined {
    if (!isPlainObject(result) || Object.values(Object.getOwnPropertyDescriptors(result)).some(({ get }) => get !== undefined)) return undefined;
    const lists = Object.keys(result).filter((key) => Array.isArray(result[key]) && (result[key] as unknown[]).length >= MIN_SIZED_ROWS);
    if (lists.length === 0) return undefined;
    // The envelope holds an empty list in place of each long one, whose two brackets are counted there.
    const envelope = { ...result, ...Object.fromEntries(lists.map((key) => [key, []])) };
    if (!isPlainData(envelope, new Set())) return undefined;
    const layout = layoutOf(envelope);
    const shared = new Set(Object.values(envelope).filter((value) => value !== null && typeof value === "object"));
    let bytes = Buffer.byteLength(write(envelope, layout), "utf8");
    for (const key of lists) {
      const rows = result[key] as unknown[];
      if (!isPlainObject(rows)) return undefined;
      // One comma between two rows. Indented, each row starts on a line of its own, four blanks in, and the closing
      // bracket on another one, two blanks in.
      bytes += rows.length - 1 + (layout === "indented" ? rows.length * 5 + 3 : 0);
      for (const row of rows) {
        const size = this.#sizeOf(row, layout, shared);
        if (size === undefined) return undefined;
        bytes += size.bytes + size.breaks * 4;
      }
    }
    return bytes;
  }
}
