/**
 * Bracketed spans of free text that a JSON reader may be asked about, found
 * in one bounded pass ({@link reachableSpans}), and the chunked integer stack
 * that pass and the JSON syntax reader keep open brackets in. Split from
 * url-credentials.ts, whose redaction reads spaced documents through it.
 */

/** The most candidate spans a JSON reader is asked about per text, which keeps the cost linear. */
export const JSON_SPAN_ATTEMPTS = 16;

/**
 * The bracketed spans of the text that pass `test` and that the walk in
 * jsonDocumentSpans in url-credentials.ts can reach, each `[start, end)`, found in one pass
 * that skips brackets inside JSON strings. The walk asks about spans
 * outermost first and at most {@link JSON_SPAN_ATTEMPTS} times, and it asks
 * about every eligible span around a span, and every outermost eligible span
 * before it, first. So a span with that many of them is never reached and is
 * not kept, an ineligible span is never kept, and what is kept stays bounded
 * however many brackets the text holds (CodeRabbit on PR #1848: a pair per
 * bracket span held 181 MiB for two million of them).
 */
export function reachableSpans(text: string, test: SpanTest): Array<[number, number]> {
  const scan: SpanScan = { open: new ChunkedIntStack(), candidates: 0, levels: [], kept: [], outermost: 0, inString: false, test };
  for (let index = 0; index < text.length; index += 1) index = scanSpanUnit(text, index, scan);
  return scan.kept.flatMap((root) => root.spans.map(([start, end]): [number, number] => [start, end])).sort((left, right) => left[0] - right[0]);
}

/**
 * Which bracketed spans a caller reads as documents: `opens` judges where a
 * span starts, when its bracket opens, and `closes` the whole span, when it
 * closes, so in order of its end.
 */
export interface SpanTest {
  /** Whether a span may start at `begin`, asked when its bracket opens. */
  readonly opens: (begin: number) => boolean;
  /** Whether the span `[begin, end)` is kept, asked when its bracket closes. */
  readonly closes: (begin: number, end: number) => boolean;
}

/** Every bracketed span. */
export const EVERY_SPAN: SpanTest = { opens: () => true, closes: () => true };

/** What {@link reachableSpans} has read so far. */
interface SpanScan {
  /**
   * The open brackets, innermost last: a candidate's start, or minus the
   * count of a run of brackets that can start no kept span (one `opens`
   * refuses, or one behind {@link JSON_SPAN_ATTEMPTS} outermost spans). Only
   * a candidate's start is kept, so unmatched brackets cost nothing each
   * (Codex review on PR #1848: two numbers per bracket held 337 MiB for
   * eight million of them).
   */
  readonly open: ChunkedIntStack;
  /** How many candidates are open. */
  candidates: number;
  /**
   * How many outermost eligible spans had closed before each open candidate
   * opened, as the candidate count from which each value holds: the values
   * never fall up the stack and stay below {@link JSON_SPAN_ATTEMPTS}.
   */
  readonly levels: Array<[from: number, before: number]>;
  /**
   * The closed outermost eligible spans with kept spans in them, each kept
   * span with how many more enclosing spans it can take before the walk
   * cannot reach it.
   */
  readonly kept: Array<{ begin: number; spans: Array<[begin: number, end: number, slack: number]> }>;
  /** How many outermost eligible spans have closed. */
  outermost: number;
  inString: boolean;
  readonly test: SpanTest;
}

/** Read the unit at `index` into the scan; returns the index of the last unit read (an escape takes two). */
function scanSpanUnit(text: string, index: number, scan: SpanScan): number {
  const char = text[index];
  if (scan.inString) {
    if (char === "\\") return index + 1;
    scan.inString = char !== '"';
  } else if (char === '"') {
    scan.inString = scan.open.size > 0;
  } else if (char === "{" || char === "[") {
    openSpan(scan, index);
  } else if ((char === "}" || char === "]") && scan.open.size > 0) {
    const top = scan.open.pop();
    // A bracket of a run closes alone, and the rest of its run stays open.
    if (top < -1) scan.open.push(top + 1);
    else if (top >= 0) closeCandidate(scan, top, index + 1);
  }
  return index;
}

/** Open a bracket at `begin`: a candidate when a kept span can start there, else one more of a run. */
function openSpan(scan: SpanScan, begin: number): void {
  if (scan.outermost < JSON_SPAN_ATTEMPTS && scan.test.opens(begin)) {
    if (scan.levels.at(-1)?.[1] !== scan.outermost) scan.levels.push([scan.candidates, scan.outermost]);
    scan.candidates += 1;
    scan.open.push(begin);
  } else if (scan.open.size > 0 && scan.open.top() < 0) {
    scan.open.push(scan.open.pop() - 1);
  } else {
    scan.open.push(-1);
  }
}

/** Close the candidate that opened at `begin` with the bracket ending at `end`. */
function closeCandidate(scan: SpanScan, begin: number, end: number): void {
  scan.candidates -= 1;
  const [from, before] = scan.levels.at(-1)!;
  if (from === scan.candidates) scan.levels.pop();
  if (!scan.test.closes(begin, end)) return;
  // Every outermost span that closed since this one opened is inside it.
  scan.outermost = before + 1;
  const spans: Array<[number, number, number]> = [[begin, end, JSON_SPAN_ATTEMPTS - 1 - before]];
  let inner = scan.kept.length;
  while (inner > 0 && scan.kept[inner - 1]!.begin >= begin) inner -= 1;
  for (const root of scan.kept.splice(inner)) {
    for (const [start, stop, slack] of root.spans) if (slack > 0) spans.push([start, stop, slack - 1]);
  }
  scan.kept.push({ begin, spans });
}

/**
 * How many entries the first chunk of a {@link ChunkedIntStack} holds, and
 * the most any chunk holds. Each chunk holds twice the last, so a shallow
 * stack costs a few bytes: every bracket-led word of a text built one, and a
 * first chunk of 4,096 entries cost 16 KiB a word (Codex review on PR #1848).
 */
const FIRST_STACK_CHUNK = 16;
const STACK_CHUNK = 4096;

/** A stack of 32-bit integers in chunks: four bytes an entry, and it grows without copying. */
export class ChunkedIntStack {
  private readonly chunks: Int32Array[] = [];
  /** The chunk that holds the innermost entry, and how many entries it holds. */
  private chunk = 0;
  private filled = 0;
  /** How many entries the stack holds. */
  size = 0;

  /** Add `value` as the innermost entry, taking a new chunk when the current one is full. */
  push(value: number): void {
    let current = this.chunks[this.chunk];
    if (current === undefined) this.chunks.push((current = new Int32Array(FIRST_STACK_CHUNK)));
    if (this.filled === current.length) {
      this.chunk += 1;
      this.filled = 0;
      if (this.chunk === this.chunks.length) this.chunks.push(new Int32Array(Math.min(current.length * 2, STACK_CHUNK)));
      current = this.chunks[this.chunk]!;
    }
    current[this.filled] = value;
    this.filled += 1;
    this.size += 1;
  }

  /** The innermost entry; the stack holds one. */
  top(): number {
    return this.chunks[this.chunk]![this.filled - 1]!;
  }

  /** Remove and return the innermost entry; the stack holds one. */
  pop(): number {
    const value = this.top();
    this.size -= 1;
    this.filled -= 1;
    if (this.filled === 0 && this.chunk > 0) {
      this.chunk -= 1;
      this.filled = this.chunks[this.chunk]!.length;
    }
    return value;
  }
}
