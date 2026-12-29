/**
 * @module sdk/history/salvage-lines
 *
 * Reads the physical lines of a damaged history for the tail salvage and says,
 * byte by byte, what is a record, what can go because it cannot hold one, and
 * what nobody can judge. A cut can fall anywhere, also inside a character, so
 * the lines are read as bytes.
 */
import { isUtf8 } from "node:buffer";
import { describeHistoryRecordDefect, isNonRecordScalar } from "../../core/history/read.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import type { HistoryEntry } from "../../types/index.js";

/** Bytes a salvage takes out of the stream, and whether it puts a line break in their place. */
export interface SalvageCut {
  /** First byte to remove. */
  start: number;
  /** First byte to keep again; equal to `start` when only a line break is missing. */
  end: number;
  /** One-based physical line of the cut. */
  line: number;
  /**
   * What the bytes are: a JSON value that is no record, a record cut off before
   * its end, padding behind a record, or the place between two records on one line.
   */
  kind: "non_record" | "incomplete" | "padding" | "separator";
}

/** Line-level salvage decisions for one stream. */
export interface SalvageScan {
  /** Every complete record, in file order. */
  entries: HistoryEntry[];
  /** What to take out before the invalid suffix, in file order. */
  cuts: SalvageCut[];
  /** Where the invalid suffix starts; undefined when there is none. */
  invalidOffset: number | undefined;
  /** One-based physical line of the invalid suffix. */
  invalidLine: number;
}

/** One decision for a physical line; offsets are relative to the line. */
type SalvageLine =
  | { kind: "kept"; entries: HistoryEntry[]; cuts: Array<Pick<SalvageCut, "start" | "end" | "kind">> }
  | { kind: "dropped"; as: "non_record" | "incomplete" }
  | { kind: "invalid" };

const RECOVER_ELSEWHERE = "Recover the damaged record from version control or a backup; no bytes were changed.";
const LINE_BREAK = 0x0a;

function refuse(message: string, required?: string): never {
  throw new PmCliError(message, EXIT_CODE.CONFLICT, {
    code: "history_salvage_refused",
    ...(required === undefined ? {} : { required }),
  });
}

/** Parse JSON, with undefined for text that is none. */
function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Whether a parsed value has every field salvage needs to judge and replay a record. */
function isWholeRecord(value: unknown): value is HistoryEntry {
  if (describeHistoryRecordDefect(value) !== null) return false;
  const entry = value as Partial<HistoryEntry>;
  return (
    Array.isArray(entry.patch) &&
    [entry.ts, entry.author, entry.op, entry.before_hash, entry.after_hash].every((field) => typeof field === "string")
  );
}

/** What a cut JSON text can lack before its brackets are closed: the rest of a string, a key, a value or a literal. */
const TORN_COMPLETIONS: readonly string[] = [
  "", '"', '":0', ":0", "0", '"":0',
  '\\"', '\\":0',
  ...["0000", "000", "00", "0"].flatMap((digits) => [`${digits}"`, `${digits}":0`]),
  "rue", "ue", "e", "alse", "lse", "se", "ull", "ll", "l",
];

/** The strings, closed or not, and the brackets of a JSON text. */
const JSON_STRUCTURE = /"(?:[^"\\]+|\\.)*"?|[[\]{}]/gsu;

/** Follow the brackets of a text that begins like an object: what would close it, and the outermost values closed in it. Undefined when it ends before the text does. */
function followBrackets(text: string): { closers: string; closed: string[] } | undefined {
  const open: Array<{ bracket: string; start: number }> = [];
  const closed: Array<{ start: number; end: number }> = [];
  for (const { 0: token, index } of text.matchAll(JSON_STRUCTURE)) {
    if (token === "{" || token === "[") open.push({ bracket: token, start: index });
    else if (token === "}" || token === "]") {
      const { start } = open.pop()!;
      if (open.length === 0) return undefined;
      // What stands inside this value goes with it, so no part of the text is read twice.
      while ((closed.at(-1)?.start ?? -1) > start) closed.pop();
      closed.push({ start, end: index + 1 });
    }
  }
  return {
    closers: open.reverse().map(({ bracket }) => (bracket === "{" ? "}" : "]")).join(""),
    closed: closed.map(({ start, end }) => text.slice(start, end)),
  };
}

/**
 * Whether a value is an object that can be a record, or holds one. Replay takes
 * a change from records that lack other fields, so a patch is enough to keep
 * one that salvage itself could not judge.
 */
function holdsRecord(text: string): boolean {
  const values = [tryParse(text)];
  while (values.length > 0) {
    const value = values.pop();
    if (typeof value !== "object" || value === null) continue;
    if (Array.isArray((value as { patch?: unknown }).patch)) return true;
    for (const nested of Object.values(value)) values.push(nested);
  }
  return false;
}

/**
 * Read a text as the beginning of one JSON object that stops before its end,
 * and say whether a complete record stands in it. Its brackets say how it would
 * have to go on; the JSON parser decides whether it can. Undefined for any
 * other text.
 */
export function readTornObject(text: string): { holdsRecord: boolean } | undefined {
  const followed = text.startsWith("{") ? followBrackets(text) : undefined;
  if (followed === undefined) return undefined;
  if (!TORN_COMPLETIONS.some((completion) => tryParse(`${text}${completion}${followed.closers}`) !== undefined)) return undefined;
  return { holdsRecord: followed.closed.some(holdsRecord) };
}

/**
 * Whether a text is an incomplete record that can go. One with a complete
 * record in it refuses: an item, or the context of a write, can hold a value
 * that looks like a record, and a record written straight behind a cut that a
 * value can follow reads the same, so nothing says which of the two it is.
 */
function isRemovable(text: string): boolean {
  const torn = readTornObject(text);
  if (torn?.holdsRecord === true) {
    refuse("History salvage cannot tell whether an object behind an incomplete record is the next record or a value inside the incomplete one.", RECOVER_ELSEWHERE);
  }
  return torn !== undefined;
}

/** The bounds of a line's content without a byte order mark, blanks around it, and the padding a crash leaves behind it. */
function contentBounds(text: string): { start: number; end: number; blankEnd: number } {
  const start = /^(?:\u00ef\u00bb\u00bf|[\t\v\f\r ])*/u.exec(text)![0].length;
  let blankEnd = text.length;
  while (blankEnd > start && "\t\v\f\r ".includes(text[blankEnd - 1]!)) blankEnd -= 1;
  let end = blankEnd;
  while (end > start && "\0\t\v\f\r ".includes(text[end - 1]!)) end -= 1;
  return { start, end, blankEnd };
}

/** Read bytes of a line as a whole record; a record that is not UTF-8 cannot be kept exactly, so it is none. */
function readRecord(bytes: Buffer, start: number, end: number): HistoryEntry | undefined {
  const content = bytes.subarray(start, end);
  const value = isUtf8(content) ? tryParse(content.toString("utf8")) : undefined;
  return isWholeRecord(value) ? value : undefined;
}

/**
 * Take apart a line that is no JSON value: a record cut off before its end, a
 * record with padding behind it, or either of them with the next record written
 * straight behind it, as pm did up to 2026.12.29. Undefined when it is nothing
 * of that kind.
 */
function takeApart(bytes: Buffer): SalvageLine | undefined {
  // One character for each byte: what JSON is made of is ASCII, so a cut inside a character cannot move an offset.
  const text = bytes.toString("latin1");
  const { start, end, blankEnd } = contentBounds(text);
  const padding = end === blankEnd ? [] : [{ start: end, end: blankEnd, kind: "padding" as const }];
  const whole = readRecord(bytes, start, end);
  if (whole !== undefined) return { kind: "kept", entries: [whole], cuts: padding };
  if (isRemovable(text.slice(start, end))) return { kind: "dropped", as: "incomplete" };
  // A record ends with its bracket, so nothing behind another end has to be tried.
  if (text[end - 1] !== "}") return undefined;
  for (let split = text.indexOf("{", start + 1); split !== -1 && split < end; split = text.indexOf("{", split + 1)) {
    // Most objects in a line end before the line does, so the text is tried first and its bytes only when it parses.
    const last = tryParse(text.slice(split, end)) === undefined ? undefined : readRecord(bytes, split, end);
    if (last === undefined) continue;
    const head = contentBounds(text.slice(0, split));
    const first = readRecord(bytes, start, head.end);
    if (first !== undefined) {
      return { kind: "kept", entries: [first, last], cuts: [{ start: head.end, end: split, kind: "separator" }, ...padding] };
    }
    if (isRemovable(text.slice(start, head.end))) {
      return { kind: "kept", entries: [last], cuts: [{ start: 0, end: split, kind: "incomplete" }, ...padding] };
    }
  }
  return undefined;
}

/** Judge one physical line without its line break, and refuse one that may hide a complete record. */
function decodeSalvageLine(bytes: Buffer): SalvageLine {
  const encoded = isUtf8(bytes);
  // The trimmed text the shared reader parses: it drops a byte order mark and the blanks around it.
  const text = bytes.toString("utf8").trim();
  const parsed = encoded ? tryParse(text) : undefined;
  if (parsed === undefined) {
    const parts = takeApart(bytes);
    if (parts !== undefined) return parts;
    if (!encoded) refuse("History salvage requires UTF-8 input; recover binary corruption from a byte-preserving backup.");
    // Every complete record begins and ends with a bracket, wherever it stands in the line.
    const open = text.indexOf("{");
    if (open !== -1 && text.includes("}", open)) {
      refuse("History salvage cannot discard a potentially complete record with trailing corruption.");
    }
    return { kind: "invalid" };
  }
  // A JSON null, boolean or number cannot encode a record, so removing it
  // conceals nothing; a string, array or partial object might, so it refuses.
  if (isNonRecordScalar(parsed)) return { kind: "dropped", as: "non_record" };
  if (describeHistoryRecordDefect(parsed) !== null) {
    refuse("History salvage would conceal interior corruption or a malformed record.", RECOVER_ELSEWHERE);
  }
  if (!isWholeRecord(parsed)) refuse("History salvage requires complete history records before the invalid tail.");
  return { kind: "kept", entries: [parsed], cuts: [] };
}

/** The physical lines of a stream, each without its line break. */
function* physicalLines(raw: Buffer): Generator<{ start: number; end: number; next: number; line: number }> {
  let line = 1;
  for (let start = 0; start < raw.length; line += 1) {
    const found = raw.indexOf(LINE_BREAK, start);
    const end = found === -1 ? raw.length : found;
    const next = Math.min(end + 1, raw.length);
    yield { start, end, next, line };
    start = next;
  }
}

/** Classify every physical line; a record after the first invalid line refuses. */
export function scanSalvageLines(raw: Buffer): SalvageScan {
  const scan: SalvageScan = { entries: [], cuts: [], invalidOffset: undefined, invalidLine: 0 };
  for (const { start, end, next, line } of physicalLines(raw)) {
    const bytes = raw.subarray(start, end);
    if (bytes.toString("utf8").trim() === "") continue;
    const decoded = decodeSalvageLine(bytes);
    if (scan.invalidOffset !== undefined) {
      if (decoded.kind === "kept") {
        refuse("History salvage would discard a record or conceal interior corruption.", RECOVER_ELSEWHERE);
      }
    } else if (decoded.kind === "kept") {
      scan.entries.push(...decoded.entries);
      scan.cuts.push(...decoded.cuts.map((cut) => ({ start: start + cut.start, end: start + cut.end, line, kind: cut.kind })));
    } else if (decoded.kind === "dropped") {
      scan.cuts.push({ start, end: next, line, kind: decoded.as });
    } else {
      scan.invalidOffset = start;
      scan.invalidLine = line;
    }
  }
  return scan;
}

/** Bytes a salvage keeps and those it removes, both in file order. */
export function applySalvageCuts(raw: Buffer, scan: SalvageScan): { kept: Buffer; removed: Buffer } {
  const retainedEnd = scan.invalidOffset ?? raw.length;
  const lineBreak = Buffer.from("\n");
  const kept: Buffer[] = [];
  let cursor = 0;
  for (const { start, end, kind } of scan.cuts) {
    kept.push(raw.subarray(cursor, start));
    if (kind === "separator") kept.push(lineBreak);
    cursor = end;
  }
  kept.push(raw.subarray(cursor, retainedEnd));
  const bytes = Buffer.concat(kept);
  // A removed final line can leave the last kept record without its line break.
  return {
    kept: bytes.length === 0 || bytes.at(-1) === LINE_BREAK ? bytes : Buffer.concat([bytes, lineBreak]),
    removed: Buffer.concat([...scan.cuts.map(({ start, end }) => raw.subarray(start, end)), raw.subarray(retainedEnd)]),
  };
}
