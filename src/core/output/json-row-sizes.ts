/**
 * @module core/output/json-row-sizes
 *
 * Measures the JSON of a large result without writing it again each time (pm-gh1966).
 * While a result is fitted to a budget, pm measures it once for every candidate and
 * again until the receipt inside it states its own size. Between these passes only the
 * envelope and the number of rows change, so each row is written once, and every pass
 * adds its size to the one of the envelope. The sum is exactly the length of the text.
 * Only lists that stand in the result itself are measured this way.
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

/** The value of a field that is there for JSON and is not computed when it is read; undefined for any other. */
function plainField(value: object, key: string | number): { value: unknown } | undefined {
  const field = Object.getOwnPropertyDescriptor(value, key);
  return field?.enumerable === true && field.get === undefined && field.set === undefined ? { value: field.value } : undefined;
}

/** Whether an object is an ordinary list, whose only fields are its entries, or an ordinary record. */
function isOrdinary(value: object): boolean {
  // First, because looking at a proxy runs code of its own.
  if (types.isProxy(value)) return false;
  const prototype = Array.isArray(value) ? Array.prototype : Object.prototype;
  return Object.getPrototypeOf(value) === prototype && !("toJSON" in value)
    && (!Array.isArray(value) || Object.keys(value).length === value.length);
}

/** Deeper data is written in full, and so is data that contains itself. */
const MAX_DEPTH = 64;

/** Whether a value is plain data, so that it has the same text each time, and holds none of the shared objects. */
function isPlainData(value: unknown, shared: ReadonlySet<unknown>, depth = 0): boolean {
  if (typeof value === "string") return isWellFormed(value);
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return true;
  if (typeof value !== "object" || depth > MAX_DEPTH || shared.has(value) || !isOrdinary(value)) return false;
  return Object.keys(value).every((key) => {
    const field = plainField(value, key);
    return field !== undefined && isWellFormed(key) && isPlainData(field.value, shared, depth + 1);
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
  #isPlain = true;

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

  /** Length of the text of the rows of a list without its brackets; undefined when one of them has no size. */
  #measureRows(rows: readonly unknown[], layout: JsonLayout, shared: ReadonlySet<unknown>): number | undefined {
    if (!isOrdinary(rows)) return undefined;
    // One comma between two rows. Indented, each row starts on a line of its own, four blanks in, and the closing
    // bracket on another one, two blanks in.
    let bytes = rows.length - 1 + (layout === "indented" ? rows.length * 5 + 3 : 0);
    for (let index = 0; index < rows.length; index += 1) {
      const size = this.#sizeOf(plainField(rows, index)?.value, layout, shared);
      if (size === undefined) return undefined;
      bytes += size.bytes + size.breaks * 4;
    }
    return bytes;
  }

  /**
   * Length of the text of a result in bytes; undefined when it has no long list, or anything in it is no plain data.
   * Such a value can change others while it is read, so nothing is measured here any more after one was met.
   */
  measure(result: Record<string, unknown>, layoutOf: (result: Record<string, unknown>) => JsonLayout): number | undefined {
    this.#isPlain &&= isOrdinary(result);
    if (!this.#isPlain) return undefined;
    const fields = Object.keys(result).map((key) => [key, plainField(result, key)] as const);
    const isLong = (value: unknown): value is unknown[] => Array.isArray(value) && !types.isProxy(value) && value.length >= MIN_SIZED_ROWS;
    if (fields.every(([, field]) => !isLong(field?.value))) return undefined;
    // The envelope holds an empty list in place of each long one, whose two brackets are counted there.
    const envelope = Object.fromEntries(fields.map(([key, field]) => [key, isLong(field?.value) ? [] : field?.value]));
    // What the envelope holds can change between two passes, so a row that shares one of its objects has no size.
    const shared = new Set(fields.map(([, field]) => field?.value).filter((value) => value !== null && typeof value === "object"));
    this.#isPlain = fields.every(([, field]) => field !== undefined) && isPlainData(envelope, new Set());
    let bytes = 0;
    const layout = this.#isPlain ? layoutOf(envelope) : "compact";
    for (const [, field] of fields) {
      if (!this.#isPlain || !isLong(field?.value)) continue;
      const rows = this.#measureRows(field.value, layout, shared);
      this.#isPlain = rows !== undefined;
      bytes += rows ?? 0;
    }
    return this.#isPlain ? bytes + Buffer.byteLength(write(envelope, layout), "utf8") : undefined;
  }
}
