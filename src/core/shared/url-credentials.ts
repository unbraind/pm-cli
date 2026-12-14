/**
 * @module core/shared/url-credentials
 * One conservative URL-userinfo redactor for every outbound surface: CLI
 * refusal envelopes, telemetry events and Sentry payloads (pm-nhauur,
 * pm-5htunt).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { unescape as percentDecoded } from "node:querystring";
import { escapeCmdMetacharacters, escapePowerShellSingleQuotes, quoteWindowsCommandArg } from "./command-line.js";
import { EXIT_CODE } from "./constants.js";
import { PmCliError } from "./errors.js";

/** Written where a possible userinfo span was removed. */
export const URL_CREDENTIAL_PLACEHOLDER = "[redacted]";

/**
 * An encoded at sign as text spells it: `%40`, or `%^40` in a cmd.exe
 * caret-escaped rendering (GH-1774), which a URL in recovery guidance takes
 * when cmd.exe would otherwise expand its percent sign.
 */
const ENCODED_AT = /%\^?40/giu;
/** A literal or encoded at sign, in any rendering. */
const AT_OR_ENCODED_AT = /@|%\^?40/iu;

/** An encoded at sign, for a test: {@link ENCODED_AT} is global and keeps its place between searches. */
const ENCODED_AT_SIGN = /%\^?40/iu;

/** Index of the last encoded at sign that starts at or before `before` (default: anywhere), or -1. */
function lastEncodedAtIndex(text: string, before = text.length): number {
  let last = -1;
  for (const match of text.matchAll(ENCODED_AT)) {
    if (match.index > before) break;
    last = match.index;
  }
  return last;
}

/**
 * Whether no URL parser can read userinfo anywhere in the token (GH-1707).
 * The authority runs from the slashes after the first `:` to the next `/`
 * (never `?` or `#`, which SSH-style parsers read as userinfo). Only an
 * authority with neither `:` nor `@`, followed by text with
 * no `:` (no nested URL, no port before a path `@`) and a token without the
 * tabs and line breaks parsers ignore, is provably public. Anything else keeps
 * the conservative span, so this exemption can only ever reveal text that
 * holds no credential, such as `/package/@scope/name` or a blob path.
 */
function provablyWithoutUserinfo(token: string, colon: number): boolean {
  if (/[\t\n\r]/u.test(token)) return false;
  // Only WHATWG special schemes end the authority at `/`; OpenSSH reads
  // `ssh://a/b@host` as user `a/b`, so other schemes keep the conservative span.
  if (!/(?:^|[^A-Za-z0-9+.-])(?:https?|wss?|ftp)$/iu.test(token.slice(0, colon))) return false;
  let authority = colon + 1;
  while (token[authority] === "/" || token[authority] === "\\") authority += 1;
  // Only `/` ends the authority here: Git and OpenSSH read userinfo across `?` and `#`.
  const delimiter = token.indexOf("/", authority) - authority;
  if (delimiter < 0) return false;
  const authorityEnd = authority + delimiter;
  // A percent escape may decode to `@` or `:` (Git decodes `%40`), so it is never provably public.
  // The rest must hold no nested URL: no scheme (`:`), no scheme-relative
  // authority (`//`) and no percent escape that could decode to either.
  return !/[:@%]/u.test(token.slice(authority, authorityEnd)) && !/[:%]|[/\\][/\\]/u.test(token.slice(authorityEnd));
}

/** A character that may continue a URL scheme to the left, or that a URL parser drops from one (`ht<tab>tps:`). */
const SCHEME_OR_DROPPED = /[A-Za-z0-9+.\-\t\n\r]/u;
/** What may not follow a drive prefix's separator: another separator, or a tab or line break a URL parser drops. */
const SEPARATOR_OR_DROPPED = /[/\\\t\n\r]/u;

/**
 * Whether `colon` is the index of a `:` that ends a Windows drive prefix, not a URL scheme
 * (GH-1847). That holds for one ASCII letter that starts the token or
 * follows a character no scheme holds and no URL parser drops, then the
 * colon and its path separator: one `/`, or a run of backslashes (`\`, or
 * `\\` and longer runs as JSON and C strings escape one). The text after
 * the separator must be no further separator and no tab or line break. No
 * URL parser reads an authority after such a prefix. A one-letter scheme
 * is not special, so a backslash after it is path text, and only two
 * slashes open its authority. That is why `c://user:pass@host`, `c:/\host`
 * and `c:/` + tab + `/host` stay schemes. The spaced-userinfo rule reads a
 * one-letter scheme as a drive too ({@link startsWithScheme}).
 */
function isDriveColon(token: string, colon: number): boolean {
  if (token[colon] !== ":" || !/[A-Za-z]/u.test(token[colon - 1] ?? "") || SCHEME_OR_DROPPED.test(token[colon - 2] ?? "")) return false;
  let end = colon + 1;
  if (token[end] === "/") end += 1;
  else while (token[end] === "\\") end += 1;
  return end > colon + 1 && !SEPARATOR_OR_DROPPED.test(token[end] ?? "");
}

/** Whether a pair of slashes, through any tab or line break between them, starts before `end`. */
function slashPairBefore(token: string, end: number): boolean {
  const pair = /\/[\t\n\r]*\//.exec(token);
  return pair !== null && pair.index < end;
}

/**
 * The first `:` of a token, or -1 when every `:` before the userinfo's end
 * at `at` ends a Windows drive prefix ({@link isDriveColon}): such a token is
 * a path, not a URL (`C:\work\node_modules\@scope\pkg`, GH-1847). A token
 * that holds any other colon before `at`, or a pair of slashes there, is read
 * exactly as it always was, from its first colon, so what it redacts and
 * registers does not change (`C:\x\//token@host`, `C:\x:y@z`).
 */
function schemeColon(token: string, at: number): number {
  const first = token.indexOf(":");
  if (first < 0 || at < first || slashPairBefore(token, at)) return first;
  for (let colon = first; colon >= 0 && colon < at; colon = token.indexOf(":", colon + 1)) {
    if (!isDriveColon(token, colon)) return first;
  }
  return -1;
}

/**
 * How a text reads before its last at sign: `drive` when every colon there
 * ends a drive prefix ({@link schemeColon}), `path` when it holds no colon
 * there (a UNC path such as `\\server\share`), and `url` otherwise.
 */
function pathKind(text: string): "drive" | "path" | "url" {
  const at = Math.max(text.lastIndexOf("@"), lastEncodedAtIndex(text));
  const first = text.indexOf(":");
  if (first < 0 || first > at) return "path";
  return schemeColon(text, at) < 0 ? "drive" : "url";
}

/** Start and end (exclusive, at the last `@`) of one URL's possible userinfo span. */
function userinfoBounds(token: string): readonly [start: number, end: number] | undefined {
  // Git decodes `%40` in an authority, so an encoded at sign ends userinfo too.
  const at = Math.max(token.lastIndexOf("@"), lastEncodedAtIndex(token));
  // A token whose colons before the `@` are all drive prefixes' (`C:\work\@scope`) is a path.
  const colon = schemeColon(token, at);
  if (at < 0 || colon < 0 || colon > at) return undefined;
  // Skip at most the two authority delimiters. A non-special scheme accepts
  // further backslashes as userinfo, and extra slashes after a special scheme
  // are only over-redacted.
  let start = colon + 1;
  while (start < at && start < colon + 3 && (token[start] === "/" || token[start] === "\\")) start += 1;
  return start === at || provablyWithoutUserinfo(token, colon) ? undefined : [start, at];
}

/** Whether text is a dotted or `localhost` host with a port a URL parser accepts (at most 65535). */
function isHostAndValidPort(text: string): boolean {
  return text.length <= HOST_PORT_MAX_LENGTH && HOST_PORT.test(text) && Number(text.slice(text.lastIndexOf(":") + 1)) <= 65_535;
}

/**
 * Whether a word provably holds no userinfo that could continue past it
 * (pm-gh1799): it has no `:`, or it is a special-scheme URL whose authority a
 * `/` inside the word ends, holds no `@` or `%`, and is a host with at most a
 * dotted or `localhost` host's valid port (`https://host.invalid:443/x`),
 * with no nested URL after it. The token rule's own exemption reads the same
 * shape as public, apart from that port.
 */
function closedWord(word: string): boolean {
  const colon = word.indexOf(":");
  if (colon < 0) return true;
  if (!/(?:^|[^A-Za-z0-9+.-])(?:https?|wss?|ftp)$/iu.test(word.slice(0, colon))) return false;
  let authority = colon + 1;
  while (word[authority] === "/" || word[authority] === "\\") authority += 1;
  const authorityEnd = word.indexOf("/", authority);
  if (authorityEnd < 0) return false;
  const host = word.slice(authority, authorityEnd);
  if (/[@%]/u.test(host) || (host.includes(":") && !isHostAndValidPort(host))) return false;
  return !/[:%]|[/\\][/\\]/u.test(word.slice(authorityEnd));
}

/**
 * Where each separately judged part of one token starts (pm-gh1799). In a
 * token with blanks, such as a message argument, a word that starts a URL
 * begins a new part only when the text since the previous start is provably
 * public: every word in it is closed ({@link closedWord}), no blank in it is a
 * tab or line break (URL parsers drop those), and the token rule finds no
 * possible userinfo in it. No userinfo can then begin before the new part and
 * end inside it, and redaction leaves every split-off part unchanged, so only
 * the last part can hold a span and the rule stays idempotent. Any other token
 * keeps its one conservative span, so a password with blanks, a slash, an
 * encoded at sign or a later scheme stays whole. Each part is judged once, so
 * the scan is linear.
 */
function urlStarts(token: string): number[] {
  const starts = [0];
  if (!/\s/u.test(token)) return starts;
  let closed = true;
  let previousEnd = 0;
  for (const match of token.matchAll(WORD_RUN)) {
    const word = match[0];
    if (/[\t\r\n]/u.test(token.slice(previousEnd, match.index))) closed = false;
    if (closed && match.index > 0 && wordStartsUrl(word)) {
      // A part with a possible userinfo of its own stays joined to the rest, whose span then covers it.
      if (userinfoBounds(token.slice(starts.at(-1), match.index)) === undefined) starts.push(match.index);
      else closed = false;
    }
    closed &&= closedWord(word);
    previousEnd = match.index + word.length;
  }
  return starts;
}

type Span = readonly [start: number, end: number];

/** The possible userinfo span of each part of text judged as one token; only the last part can hold one. */
function partSpans(token: string): Span[] {
  const starts = urlStarts(token);
  const spans: Span[] = [];
  starts.forEach((start, index) => {
    const bounds = userinfoBounds(token.slice(start, starts[index + 1]));
    if (bounds) spans.push([start + bounds[0], start + bounds[1]]);
  });
  return spans;
}

/** Start and end (exclusive, at that part's last `@`) of the possible userinfo span of each part of a value judged whole, as an identity always is. */
function wholeValueSpans(token: string): Span[] {
  // Userinfo always ends at a literal or encoded at sign, so a token without one has no span to look for.
  return AT_OR_ENCODED_AT.test(token) ? partSpans(token) : [];
}

/** An inline option's name and `=` before its value (`--gate-evidence=`); a name holds no `:`, `@` or `%`. */
const INLINE_OPTION_PREFIX = /^-{1,2}[A-Za-z0-9][A-Za-z0-9_-]*=/;

/**
 * The index of the quote that closes the double-quoted run opened at `open`,
 * or the text's length when none does. A quote behind an odd number of
 * backslashes is escaped, which is how a JSON tokenizer reads it. The quotes
 * are found by a native search, so a long run costs one search and not one
 * step for each code unit.
 */
function closingQuote(text: string, open: number): number {
  for (let close = text.indexOf("\"", open + 1); close >= 0; close = text.indexOf("\"", close + 1)) {
    let backslashes = 0;
    while (text[close - 1 - backslashes] === "\\") backslashes += 1;
    if (backslashes % 2 === 0) return close;
  }
  return text.length;
}

/**
 * Whether JSON.parse accepts the text, decided by reading its syntax without
 * building its value. A parse built every member first, so a text that
 * fails late (a lead that ends inside a string, an enclosing span with prose
 * inside it) built a million members before failing, and every parse of a
 * document built them again (Codex review on PR #1848). This reads the
 * grammar JSON.parse reads (RFC 8259): blanks are space, tab, line feed and
 * carriage return, and a string holds no unescaped control character. V8
 * reads any depth, so the open brackets are kept on a stack of their own,
 * four bytes a level. A long text's verdict is kept for the turn
 * ({@link rememberVerdict}).
 */
function parsesAsJsonDocument(text: string): boolean {
  if (text.length < JUDGED_TEXT_LENGTH) return jsonSyntax.accepts(text);
  const known = judgedEntry(text);
  if (known?.valid !== undefined) {
    // The verdict asked about last is kept longest.
    judged.splice(judged.indexOf(known), 1);
    judged.push(known);
    return known.valid;
  }
  const valid = jsonSyntax.accepts(text);
  rememberVerdict(text, valid);
  return valid;
}

/** The syntax reader {@link parsesAsJsonDocument} asks, held on an object so a test can count what it reads. */
const jsonSyntax = { accepts: isJsonText };

/** Whether the text is one JSON value with only blanks around it. */
function isJsonText(text: string): boolean {
  const open = new ChunkedIntStack();
  let at = jsonValueEnd(text, skipJsonBlanks(text, 0), open);
  while (at >= 0) {
    at = skipJsonBlanks(text, at);
    if (open.size === 0) return at === text.length;
    at = afterJsonValue(text, at, open);
  }
  return false;
}

/** An open array's mark on the stack of {@link isJsonText}; an open object's is 1. */
const JSON_ARRAY = 0;
const JSON_OBJECT = 1;

/**
 * Read what follows a value inside an open array or object at `at`: a comma
 * and the next member, or the closing bracket. Returns the index after it,
 * or -1 where the text is no JSON.
 */
function afterJsonValue(text: string, at: number, open: ChunkedIntStack): number {
  const unit = text[at];
  if (unit === (open.top() === JSON_ARRAY ? "]" : "}")) {
    open.pop();
    return at + 1;
  }
  if (unit !== ",") return -1;
  const next = skipJsonBlanks(text, at + 1);
  const value = open.top() === JSON_OBJECT ? afterJsonKey(text, next) : next;
  return value < 0 ? -1 : jsonValueEnd(text, value, open);
}

/**
 * Read one value at `at`. A scalar is read whole; an opening bracket is kept
 * open, and the value read is its first member's, or the bracket closes at
 * once where it is empty. Returns the index after what was read, or -1.
 */
function jsonValueEnd(text: string, start: number, open: ChunkedIntStack): number {
  let at = start;
  for (;;) {
    const unit = text[at];
    if (unit !== "[" && unit !== "{") return jsonScalarEnd(text, at);
    const object = unit === "{";
    at = skipJsonBlanks(text, at + 1);
    if (text[at] === (object ? "}" : "]")) return at + 1;
    open.push(object ? JSON_OBJECT : JSON_ARRAY);
    if (object) at = afterJsonKey(text, at);
    if (at < 0) return -1;
  }
}

/** Read a member name and its colon at `at`; returns the index of the value after them, or -1. */
function afterJsonKey(text: string, at: number): number {
  if (text[at] !== '"') return -1;
  const end = jsonStringEnd(text, at);
  if (end < 0) return -1;
  const colon = skipJsonBlanks(text, end);
  return text[colon] === ":" ? skipJsonBlanks(text, colon + 1) : -1;
}

/** The index after the string, number, `true`, `false` or `null` at `at`, or -1. */
function jsonScalarEnd(text: string, at: number): number {
  const unit = text[at];
  if (unit === '"') return jsonStringEnd(text, at);
  for (const word of JSON_WORDS) if (text.startsWith(word, at)) return at + word.length;
  return unit === "-" || isAsciiDigit(text.charCodeAt(at)) ? jsonNumberEnd(text, at) : -1;
}

const JSON_WORDS = ["true", "false", "null"];

/**
 * The index after the JSON string opened at `open`, or -1 where it does not
 * close or holds what JSON forbids. Each run of plain units is skipped by a
 * native search, so a long string costs one search, not one step per unit.
 */
function jsonStringEnd(text: string, open: number): number {
  let at = open + 1;
  for (;;) {
    JSON_STRING_RUN.lastIndex = at;
    JSON_STRING_RUN.test(text);
    at = JSON_STRING_RUN.lastIndex;
    // A run ends at a quote, an escape, a C0 control character or the text's end.
    if (text[at] === '"') return at + 1;
    if (text[at] !== "\\") return -1;
    at = jsonEscapeEnd(text, at + 1);
    if (at < 0) return -1;
  }
}

/**
 * A run of code units a JSON string holds as written: any but a quote, a
 * backslash or a C0 control character. It always matches. It reads code
 * units, without the unicode flag: a unicode class can match one unit or a
 * pair, so V8 keeps a backtrack entry per character and a nine-million-unit
 * two-byte run exhausted its stack (Codex review on PR #1848).
 */
const JSON_STRING_RUN = /[\x20\x21\x23-\x5b\x5d-\uffff]*/y;

/** The index after a JSON escape whose letter is at `at`, or -1. */
function jsonEscapeEnd(text: string, at: number): number {
  if (text[at] !== "u") return at < text.length && JSON_SINGLE_ESCAPES.includes(text[at]!) ? at + 1 : -1;
  for (let digit = 1; digit <= 4; digit += 1) if (!isAsciiHexDigit(text.charCodeAt(at + digit))) return -1;
  return at + 5;
}

/** The characters that may follow a backslash in a JSON string, `u` aside. */
const JSON_SINGLE_ESCAPES = '"\\/bfnrt';

/** The index after the JSON number at `at`, or -1: an optional minus, an integer without a leading zero, a fraction, an exponent. */
function jsonNumberEnd(text: string, start: number): number {
  let at = text[start] === "-" ? start + 1 : start;
  if (text[at] === "0") at += 1;
  else if (isAsciiDigit(text.charCodeAt(at))) at = asciiDigitsEnd(text, at);
  else return -1;
  if (text[at] === ".") {
    const fraction = asciiDigitsEnd(text, at + 1);
    if (fraction === at + 1) return -1;
    at = fraction;
  }
  if (text[at] !== "e" && text[at] !== "E") return at;
  const exponent = text[at + 1] === "+" || text[at + 1] === "-" ? at + 2 : at + 1;
  const end = asciiDigitsEnd(text, exponent);
  return end === exponent ? -1 : end;
}

function asciiDigitsEnd(text: string, from: number): number {
  let at = from;
  while (isAsciiDigit(text.charCodeAt(at))) at += 1;
  return at;
}

function isAsciiDigit(unit: number): boolean {
  return unit >= 0x30 && unit <= 0x39;
}

function isAsciiHexDigit(unit: number): boolean {
  return isAsciiDigit(unit) || (unit >= 0x41 && unit <= 0x46) || (unit >= 0x61 && unit <= 0x66);
}

/** The index of the first unit from `at` on that is no JSON blank. */
function skipJsonBlanks(text: string, from: number): number {
  let at = from;
  while (at < text.length && JSON_BLANKS.includes(text[at]!)) at += 1;
  return at;
}

/**
 * Keep a long text's verdict until the outermost redaction returns
 * ({@link oneRedaction}), so no text outlives the call that read it. Where all are taken, the verdict
 * asked about least recently gives way, unless a reading is still reading
 * its text ({@link whileReading}). So a document keeps its verdict however many
 * documents inside it are judged meanwhile (Codex review on PR #1848: eight
 * nested documents pushed their parent's out), and documents already read
 * make way for the next (a later shorter document found no room among eight
 * longer ones kept for their length).
 */
function rememberVerdict(text: string, valid: boolean): void {
  // A kept text keeps its place, and its units are already counted, or it is held by its readers whatever the
  // memo keeps and counts against neither bound.
  const entry = judgedEntry(text);
  if (entry !== undefined) {
    entry.valid = valid;
    forgetVerdictsAfterTurn();
    return;
  }
  keepVerdict({ text, valid, readers: 0 });
}

/**
 * Keep an entry no reading holds, the oldest such entries leaving first so
 * that at most {@link JUDGED_TEXTS} of them, of at most
 * {@link JUDGED_UNITS} units, are kept. A longer text is not kept and is read
 * again where it is asked about.
 */
function keepVerdict(entry: JudgedText): void {
  if (entry.text.length > JUDGED_UNITS) return;
  let unread = 0;
  for (const known of judged) if (known.readers === 0) unread += known.text.length;
  for (let index = 0; index < judged.length && (unreadVerdicts() >= JUDGED_TEXTS || unread + entry.text.length > JUDGED_UNITS); ) {
    const known = judged[index]!;
    if (known.readers > 0) index += 1;
    else {
      judged.splice(index, 1);
      unread -= known.text.length;
    }
  }
  judged.push(entry);
  forgetVerdictsAfterTurn();
}

/** How many kept verdicts no reading holds. */
function unreadVerdicts(): number {
  return judged.filter((known) => known.readers === 0).length;
}

/** How many redactions are running, one inside another; the outermost forgets the kept verdicts as it returns. */
let redactionDepth = 0;

/**
 * Run one redaction, and forget every kept verdict once the outermost one
 * returns. A kept text can be a slice that holds the whole text it was cut
 * from, so an SDK caller redacting several diagnostics in one turn kept each
 * alive until the turn ended (CodeRabbit on PR #1848). The readings and
 * passes of one redaction still share verdicts.
 */
function oneRedaction(redact: (text: string) => string, text: string): string {
  redactionDepth += 1;
  try {
    return redact(text);
  } finally {
    redactionDepth -= 1;
    if (redactionDepth === 0) judged.splice(0);
  }
}

/** Whether a microtask is queued to forget every verdict once the current turn ends. */
let forgetQueued = false;

/**
 * Forget every verdict once the current turn ends, where a reading ran
 * outside any redaction (an invocation's registration); no reading spans a
 * turn, so none holds a text then.
 */
function forgetVerdictsAfterTurn(): void {
  if (forgetQueued) return;
  forgetQueued = true;
  queueMicrotask(() => {
    judged.splice(0);
    forgetQueued = false;
  });
}

/**
 * A long text {@link parsesAsJsonDocument} has judged or a reading is
 * reading, with its verdict once judged and how many readings read it.
 */
interface JudgedText {
  readonly text: string;
  valid: boolean | undefined;
  readers: number;
}

/**
 * The kept entry for a text. Entries are found by comparing texts, never by
 * hashing them: a hash of a long slice of a text copies the slice first, and
 * looking one up in a map copied a 64 MiB document twice (Codex review on PR
 * #1848). Few entries are kept, and the texts no reading holds are bounded in
 * units, so a lookup compares a bounded number of units beside the texts
 * being read.
 */
function judgedEntry(text: string): JudgedText | undefined {
  return judged.find((known) => known.text === text);
}

/** Run `read` with `text`'s verdict kept, where it is long, whatever else is judged meanwhile. */
function whileReading<T>(text: string, read: () => T): T {
  if (text.length < JUDGED_TEXT_LENGTH) return read();
  let entry = judgedEntry(text);
  if (entry === undefined) judged.push((entry = { text, valid: undefined, readers: 0 }));
  entry.readers += 1;
  try {
    return read();
  } finally {
    entry.readers -= 1;
    // Its last reader done, a text read without a verdict leaves no entry behind, and one with a verdict is
    // kept as a new verdict is: a verdict set while the text was read was kept past both bounds, and the
    // children of a long document accumulated 52 million units (Codex review round 48 on PR #1848).
    if (entry.readers === 0) {
      judged.splice(judged.indexOf(entry), 1);
      if (entry.valid !== undefined) keepVerdict(entry);
    }
  }
}

/**
 * Record that `replaced` is a JSON document where `document` is a long one
 * the token rule read as such: the rule's spans then lie inside its strings,
 * between whole escapes, and a placeholder holds no quote, backslash or
 * control character, so each string stays a string. The token rule's next
 * pass then reads the replaced document without reading its syntax again
 * (Codex review on PR #1848: a document and its replacement pushed each
 * other's verdict out and were each read twice).
 */
function carryDocumentVerdict(document: string, replaced: string): void {
  if (replaced.length >= JUDGED_TEXT_LENGTH && documentOpenerEnd(document) >= 0 && judgedEntry(document)?.valid === true) {
    rememberVerdict(replaced, true);
  }
}

/**
 * The shortest text whose verdict {@link parsesAsJsonDocument} keeps, how
 * many such verdicts it keeps, and the verdicts, the one asked about least
 * recently first. One redaction reads a spaced document in several readings
 * and passes, each asking whether it is JSON, so a long document's verdict
 * is kept for the redaction: a syntax read builds nothing, but reading a million
 * members again in every reading doubled the time. A reading that changes
 * the document carries its verdict to the replacement
 * ({@link carryDocumentVerdict}). Thirty-two is twice the candidates one
 * text's discovery reads ({@link JSON_SPAN_ATTEMPTS}), so a text's documents
 * and their replacements are all still known when the next settle pass finds
 * them again. A shorter text is read again, cheaply, so the many words a
 * reading tries never push a document's verdict out. The texts no reading is
 * reading hold at most four million units: each settle pass of a long
 * document left a version behind, and fourteen versions of a 12 MiB document
 * peaked at 282 MiB (Codex review on PR #1848).
 */
const JUDGED_TEXT_LENGTH = 65_536;
const JUDGED_TEXTS = 32;
const JUDGED_UNITS = 4 * 1024 * 1024;
const judged: JudgedText[] = [];

/**
 * Where each string literal of a JSON document starts and ends (exclusive of
 * its quotes), keys included, or undefined when the text is not one whole JSON
 * object or array. A text JSON.parse would refuse reads as not a document,
 * so the token keeps its one conservative span.
 */
function jsonStringLiterals(text: string): Iterable<Span> | undefined {
  const opened = documentOpenerEnd(text);
  if (opened < 0 || !parsesAsJsonDocument(text)) return undefined;
  return literalsFrom(text, opened);
}

/**
 * The string literals of a valid JSON text from `from` on, yielded as they are
 * found, so a document of many strings holds no list of them (Codex review on
 * PR #1848).
 */
function* literalsFrom(text: string, from: number): Generator<Span> {
  // The text is valid JSON, so every quote outside a literal opens one and every literal closes.
  for (let open = text.indexOf("\"", from); open >= 0; ) {
    const close = closingQuote(text, open);
    yield [open + 1, close];
    open = text.indexOf("\"", close + 1);
  }
}

/**
 * A valid JSON string literal's text as decoded, and the written index of a
 * decoded unit or of the decoded text's end. The text is decoded by the JSON
 * reader itself, and a unit's written index is found by walking forward from
 * the last one asked about, a run between escapes in one step, so no table
 * is built and units asked about in order cost one walk of the literal
 * (Codex review on PR #1848: per-escape tables held 355 MiB for 800k escapes,
 * and a search per span boundary made mapping n log n). A unit before the
 * last one asked about starts the walk again.
 */
function decodeJsonLiteral(written: string): { decoded: string; offsetOf: (unit: number) => number } {
  let unitAt = 0;
  let writtenAt = 0;
  // The first escape at or after `writtenAt`: -1 for none, -2 while not looked for. It is looked for again only
  // once passed, so units asked about in order search the literal once (Codex review on PR #1848: a search per
  // question scanned the rest of an escape-free literal at every span boundary).
  let escapeAt = -2;
  const offsetOf = (unit: number): number => {
    if (unit < unitAt) {
      unitAt = 0;
      writtenAt = 0;
      escapeAt = -2;
    }
    while (unitAt < unit) {
      if (escapeAt !== -1 && escapeAt < writtenAt) escapeAt = written.indexOf("\\", writtenAt);
      if (escapeAt === writtenAt) {
        writtenAt += written[writtenAt + 1] === "u" ? 6 : 2;
        unitAt += 1;
        continue;
      }
      const step = Math.min((escapeAt < 0 ? written.length : escapeAt) - writtenAt, unit - unitAt);
      writtenAt += step;
      unitAt += step;
    }
    return writtenAt;
  };
  return { decoded: JSON.parse(`"${written}"`) as string, offsetOf };
}

/**
 * One possible userinfo span of a token, with where its secret starts (after
 * the first colon when a password follows, else at the span's start) and
 * every spelling of that secret the invocation registers: the secret as a
 * consumer of the value reads it, and each written spelling that differs.
 */
interface CredentialSpan {
  readonly start: number;
  readonly secretStart: number;
  readonly end: number;
  readonly secrets: readonly string[];
}

/** How many JSON documents deep a string is still read as a document of its own; a deeper string keeps its one conservative span. */
const JSON_DOCUMENT_DEPTH = 4;
/**
 * A run of units that are not white space, for `matchAll`. No pattern here
 * that repeats a class over a word or a text carries the unicode flag: V8 then
 * keeps a backtrack entry for each unit of a two-byte text, and a run of
 * millions exhausted its regexp stack, on Node 24 for every such class and on
 * Node 26 for this one. A document's decoded string can make a one-byte word
 * two-byte (Codex review rounds 47 and 48 on PR #1848). Read unit by unit,
 * `\S+` finds the same runs, since no white space is a surrogate.
 */
const WORD_RUN = /\S+/g;

/**
 * Where text from `from` on opens a JSON object or array, whether or not it
 * then parses as one: the index after its bracket, or -1. Blanks are skipped
 * unit by unit: a unicode pattern over a run of millions of blanks in a
 * two-byte text exhausted V8's regexp stack on Node 24 (Codex review on PR
 * #1848).
 */
function documentOpenerEnd(text: string, from = 0): number {
  const at = skipJsonBlanks(text, from);
  return text[at] === "[" || text[at] === "{" ? at + 1 : -1;
}

/** The tabs and line breaks a URL parser drops wherever they stand, a scheme's letters included. */
const DROPPED_BY_URL_PARSERS = String.raw`[\t\n\r]*`;

/**
 * The two letters beyond ASCII that a unicode case-insensitive pattern folds
 * to an ASCII letter, by the letter they fold to: long s and the Kelvin sign.
 * A pattern that drops the unicode flag ({@link WORD_RUN}) names them, so it
 * matches the same units.
 */
const UNICODE_ASCII_FOLDS: Readonly<Record<string, string>> = { s: String.raw`\u017F`, k: String.raw`\u212A` };

/** A letter of a case-insensitive pattern without the unicode flag, with the letter beyond ASCII that folds to it. */
function foldedLetter(letter: string): string {
  const fold = UNICODE_ASCII_FOLDS[letter];
  return fold === undefined ? letter : `[${letter}${fold}]`;
}

/**
 * The colon of a special scheme (`http`, `https`, `ws`, `wss`, `ftp`). A URL
 * parser reads an authority after it whether two slashes follow, one, or none
 * (`https:/token@host`, `https:token@host`), and reads the scheme through any
 * tab or line break (`ht<tab>tps:`).
 */
const SPECIAL_SCHEME_COLON = new RegExp(
  `(?<![A-Za-z0-9+.${Object.values(UNICODE_ASCII_FOLDS).join("")}-])(?:${["https", "http", "wss", "ws", "ftp"]
    .map((scheme) => [...scheme].map(foldedLetter).join(DROPPED_BY_URL_PARSERS))
    .join("|")})${DROPPED_BY_URL_PARSERS}:`,
  "gi",
);

/** A slash as a URL parser reads one before an authority: `/`, or `\` in a special scheme. */
function isAuthoritySlash(character: string | undefined): boolean {
  return character === "/" || character === "\\";
}

/** A tab or line break, which a URL parser drops wherever it stands. */
function isDroppedByUrlParsers(character: string | undefined): boolean {
  return character === "\t" || character === "\n" || character === "\r";
}

/** The spans of text judged as one value, each with the secret it spells in that text. */
function wholeTokenSpans(token: string): CredentialSpan[] {
  return partSpans(token).map(([start, end]): CredentialSpan => {
    const secretStart = start + userinfoSecretStart(token.slice(start, end));
    return { start, secretStart, end, secrets: [token.slice(secretStart, end)] };
  });
}

/**
 * The possible userinfo of one scheme-relative authority, `text` from `start`
 * to `end`: everything before its last at sign, literal or, when `encodedAt`
 * says so, encoded. Userinfo of blanks alone is no secret, so a comment such
 * as `// @ts-expect-error` has none. A URL parser drops tabs and line breaks
 * before it reads the userinfo, so the secret is registered in that reading
 * too: `token:<tab>` is a token before an empty password, not a password of
 * one tab.
 */
function authoritySpan(text: string, start: number, end: number, encodedAt: boolean): CredentialSpan | undefined {
  const authority = text.slice(start, end);
  const at = encodedAt ? Math.max(authority.lastIndexOf("@"), lastEncodedAtIndex(authority)) : authority.lastIndexOf("@");
  if (at <= 0 || !/\S/u.test(authority.slice(0, at))) return undefined;
  const userinfo = authority.slice(0, at);
  const secretStart = start + userinfoSecretStart(userinfo);
  const secrets = [text.slice(secretStart, start + at)];
  const parsed = userinfo.replaceAll(/[\t\n\r]/gu, "");
  if (parsed !== userinfo) secrets.push(parsed.slice(userinfoSecretStart(parsed)));
  return { start, secretStart, end: start + at, secrets };
}

/**
 * The possible userinfo of every authority in text that a parser reads after
 * two slashes, scheme-relative ones first of all
 * (`//token@host/path`). Such a URL has no scheme colon, and the token rule
 * needs one, yet a URL parser resolves it against its base and sends the
 * userinfo. A parser reads an authority after two or more slashes or
 * backslashes, drops tabs and line breaks wherever they stand, and skips any
 * further slashes, so `//<tab>token@host`, `///token@host` and a run after
 * leading blanks are all read here. The authority is read in every way
 * {@link AUTHORITY_ENDS} lists, so a token before a query that holds a colon
 * and an at sign is still the secret (`https://token@host?next=a:b@c`), and
 * so is one that holds or starts with a backslash after a scheme that is not
 * special ({@link authorityStarts}).
 * The authority of a URL with a scheme is read the same way, and after a
 * special scheme behind any number of slashes: there the token rule already
 * removes the text, and this reading adds the secret a parser takes from the
 * authority, which the token rule misses for a bare token before a host port
 * (`https://token@host:8443/path@tag`). The whole-document reading
 * registered that token, so an echo of it must stay removed. A reading that
 * takes a backslash for userinfo is a parser's for a scheme that is not
 * special, which opens an authority only behind slashes, so it is read only
 * from such a start: behind backslashes (a UNC path such as
 * `\\server\share\@scope`) only a special parser reads an authority, and a
 * backslash ends it there (GH-1847). A fixed number of reads of the text,
 * whatever it holds.
 */
function authoritySpans(text: string): CredentialSpan[] {
  // A path's backslashes are separators (GH-1847); text that reads as a URL is segmented as it always was.
  const kind = pathKind(text);
  const { all, slashOpened } = authorityStarts(text, kind === "drive");
  // Readings that cannot differ are read once: without a backslash the two userinfo endings end every
  // authority at the same unit from the same starts, and without an encoded at sign both readings take the
  // same at sign. Each repeat read half a million starts again (Codex review round 49 on PR #1848).
  const backslash = text.includes("\\");
  const endings = (WHITE_SPACE.test(text) ? [...AUTHORITY_ENDS, ...SENTENCE_ENDS] : AUTHORITY_ENDS).filter(
    ({ backslashIsUserinfo }) => backslash || !backslashIsUserinfo,
  );
  const encodedAts = ENCODED_AT_SIGN.test(text) ? [true, false] : [false];
  return endings.flatMap(({ ends, backslashIsUserinfo }) =>
    encodedAts.flatMap((encodedAt) => segmentSpans(text, backslashIsUserinfo && kind !== "url" ? slashOpened : all, ends, encodedAt)));
}

/**
 * Every place an authority may start, in ascending order (`all`): behind a
 * special scheme and its slashes, behind each run of two or more slashes or
 * backslashes that is no drive prefix's separator in a `drivePath`
 * ({@link isDriveColon}), and at a backslash that follows exactly two slashes.
 * After a scheme that is not special a parser opens the authority behind
 * those two slashes and reads the backslash as userinfo (`git://\token@host`),
 * where after a special scheme it is one more slash to skip. `slashOpened`
 * keeps the starts such a parser also opens: behind a special scheme, behind
 * a run of slashes alone, and at that backslash. Behind a run that holds a
 * backslash only a special parser reads an authority (GH-1847).
 */
function authorityStarts(text: string, drivePath: boolean): { all: number[]; slashOpened: number[] } {
  const starts = new AscendingStarts(text);
  let index = 0;
  while (index < text.length) index = indexOfNext(AUTHORITY_SLASH, text, starts.readRun(text, index, drivePath));
  return starts.lists();
}

/**
 * The starts of {@link authorityStarts}, kept in ascending order as two
 * ascending scans give them, a start both give kept once: two sets of half a
 * million starts, then sorted copies, were most of a slash-only string's
 * cost (Codex review round 49 on PR #1848). The special schemes are found as
 * the slash scan reaches them, each by its end alone, and the slash-opened
 * starts are `all` itself until a start that is not slash-opened is kept: a
 * list of every scheme start and two copies of it, each built from a match
 * object per scheme, were most of a string of 1.6 million schemes' cost (Codex
 * review round 50 on PR #1848).
 */
class AscendingStarts {
  private readonly all: StartList;
  private slashOpened: StartList | undefined;
  private readonly text: string;
  private readonly schemes: RegExp;
  /** The next special scheme's authority start, or -1 once there is none. */
  private nextScheme: number;

  constructor(text: string) {
    this.text = text;
    this.all = new StartList(text);
    this.schemes = new RegExp(SPECIAL_SCHEME_COLON);
    this.nextScheme = this.findScheme();
  }

  /**
   * Read the run of slashes and backslashes at `index`, with the tabs and
   * line breaks a parser drops inside it, keep the starts it opens, and
   * return where it ends. Its slashes are counted, up to three, not spelled,
   * so a run builds no string.
   */
  readRun(text: string, index: number, drivePath: boolean): number {
    const runStart = index;
    let slashes = 0;
    let forwardPair = true;
    let backslash = false;
    for (; isAuthoritySlash(text[index]) || (slashes > 0 && isDroppedByUrlParsers(text[index])); index += 1) {
      const character = text[index];
      if (!isAuthoritySlash(character)) continue;
      backslash ||= character === "\\";
      if (slashes === 2 && forwardPair && character === "\\") this.add(index, true);
      forwardPair &&= slashes >= 2 || character === "/";
      slashes = Math.min(slashes + 1, 3);
    }
    // The backslashes of a drive prefix are path text (`C:\\work`), never an authority's opening (GH-1847).
    if (slashes >= 2 && !isDriveSeparator(text, runStart, drivePath)) this.add(index, !backslash);
    return index;
  }

  /** Both lists, once every scheme start is kept; where slashes open every start, they are one array. */
  lists(): { all: number[]; slashOpened: number[] } {
    this.keepSchemeStarts(Number.POSITIVE_INFINITY);
    return { all: this.all.starts, slashOpened: (this.slashOpened ?? this.all).starts };
  }

  private add(start: number, bySlashes: boolean): void {
    this.keepSchemeStarts(start);
    this.keep(start, bySlashes);
  }

  /** The authority start behind the next special scheme, found by the match's end alone, or -1. */
  private findScheme(): number {
    return this.schemes.test(this.text) ? afterAuthoritySlashes(this.text, this.schemes.lastIndex) : -1;
  }

  private keepSchemeStarts(through: number): void {
    for (; this.nextScheme >= 0 && this.nextScheme <= through; this.nextScheme = this.findScheme()) this.keep(this.nextScheme, true);
  }

  private keep(start: number, bySlashes: boolean): void {
    // The first start that is not slash-opened, and that the list of all would keep, parts the two lists.
    if (!bySlashes && this.slashOpened === undefined && this.all.keeps(start)) this.slashOpened = this.all.copy();
    if (bySlashes) this.slashOpened?.add(start);
    this.all.add(start);
  }
}

/**
 * Ascending authority starts, each kept once, without the starts that no
 * reading opens a segment at. {@link segmentSpans} skips a start before the
 * end of the segment it last opened, and under every reading that end lies
 * at or after the first unit of {@link ANY_AUTHORITY_END} from the last kept
 * start. So a start before that unit is skipped by every reading, and 1.6
 * million schemes with no slash between them are one start (Codex review
 * round 50 on PR #1848).
 */
class StartList {
  readonly starts: number[];
  private readonly text: string;
  /** The first unit of {@link ANY_AUTHORITY_END} at or after the last kept start. */
  private end: number;

  constructor(text: string, starts: number[] = [], end = -1) {
    this.text = text;
    this.starts = starts;
    this.end = end;
  }

  keeps(start: number): boolean {
    return this.starts.length === 0 || (start !== this.starts.at(-1) && start >= this.end);
  }

  add(start: number): void {
    if (!this.keeps(start)) return;
    this.starts.push(start);
    this.end = indexOfNext(ANY_AUTHORITY_END, this.text, start);
  }

  copy(): StartList {
    return new StartList(this.text, this.starts.slice(), this.end);
  }
}

/** Whether the run of slashes at `runStart` is a drive prefix's separator in a drive path ({@link isDriveColon}). */
function isDriveSeparator(text: string, runStart: number, drivePath: boolean): boolean {
  return drivePath && isDriveColon(text, runStart - 1);
}

/** A slash or backslash, as {@link isAuthoritySlash} reads one. */
const AUTHORITY_SLASH = /[/\\]/gu;

/**
 * Every reading of where an authority ends: at the next slash or backslash
 * alone (some parsers read userinfo across `?` and `#`); where a URL parser
 * ends it after a special scheme, at a slash, a backslash, `?` or `#`; and
 * where it ends it after any other scheme, for which a backslash is userinfo
 * like any other character. Each is read with and without an encoded at sign
 * as the end of the userinfo, since a parser takes `%40` in a host for host
 * text (`token:@host%40name`).
 */
const AUTHORITY_ENDS = [
  { ends: AUTHORITY_SLASH, backslashIsUserinfo: false },
  { ends: /[/\\?#]/gu, backslashIsUserinfo: false },
  { ends: /[/?#]/gu, backslashIsUserinfo: true },
] as const;

/**
 * The readings a sentence gives a URL: the two parser endings, and white
 * space as well. The userinfo of a URL in prose is then read on its own when
 * a colon and a later at sign follow it (`https://token@host:8080 mail@example`),
 * where the wider readings take the text up to that later at sign for the
 * userinfo and register only what follows its first colon. Each of these
 * spans lies inside a wider one, so it adds a secret to register and removes
 * nothing more.
 */
const SENTENCE_ENDS = [
  { ends: /[/\\?#\s]/gu, backslashIsUserinfo: false },
  { ends: /[/?#\s]/gu, backslashIsUserinfo: true },
] as const;

/** White space of any kind: only a string that holds some has a sentence reading of its own. */
const WHITE_SPACE = /\s/u;

/**
 * A unit some reading ends an authority at: every unit of
 * {@link AUTHORITY_ENDS} and {@link SENTENCE_ENDS}, and no other.
 */
const ANY_AUTHORITY_END = /[/\\?#\s]/g;

/** Where `pattern` next matches at or after `from`, or the text's length: a native search, so a long stretch costs one search. */
function indexOfNext(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  // Each pattern read here matches one unit, so a test places it without building a match: a match per
  // authority start was most of what a string of half a million starts allocated (Codex review round 49 on
  // PR #1848).
  return pattern.test(text) ? pattern.lastIndex - 1 : text.length;
}

/**
 * The possible userinfo of the authority at each start, where an authority
 * runs to the next character `ends` matches. Starts inside an authority that
 * was already read are skipped: their userinfo ends at the same at sign and
 * is a suffix of the one read, so its span and its secret lie inside it.
 * Each stretch of the text is therefore read once, however many starts it
 * holds.
 */
/**
 * Whether a segment, read at ascending starts, can hold the at sign a reading takes. A written at sign is
 * found once for every start before it, so a segment that holds none, which has no userinfo, is never cut out
 * of the text (Codex review round 49 on PR #1848: half a million one-unit segments were each copied). The
 * encoded reading takes either spelling and reads every segment.
 */
function segmentHoldsAt(text: string, encodedAt: boolean): (start: number, end: number) => boolean {
  if (encodedAt) return () => true;
  let nextAt = -1;
  return (start, end) => {
    if (nextAt < start) {
      nextAt = text.indexOf("@", start);
      if (nextAt < 0) nextAt = text.length;
    }
    return nextAt < end;
  };
}

function segmentSpans(text: string, starts: readonly number[], ends: RegExp, encodedAt: boolean): CredentialSpan[] {
  const spans: CredentialSpan[] = [];
  let end = -1;
  const holdsAt = segmentHoldsAt(text, encodedAt);
  // Indexed, not iterated: an iterator built a result for each of half a million starts.
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index]!;
    if (start < end) continue;
    end = indexOfNext(ends, text, start);
    if (!holdsAt(start, end)) continue;
    const span = authoritySpan(text, start, end, encodedAt);
    if (span) spans.push(span);
  }
  return spans;
}

/** The first position at or after `index` that is no slash and no tab or line break a parser drops. */
function afterAuthoritySlashes(text: string, index: number): number {
  let start = index;
  while (isAuthoritySlash(text[start]) || isDroppedByUrlParsers(text[start])) start += 1;
  return start;
}

/**
 * Spans in ascending order, with spans that overlap joined into one that
 * registers the secrets of each. The span being joined collects its secrets
 * in place, so one wide span over many others stays linear. A span read
 * before, by another reading of the same userinfo, adds nothing: it is told
 * by its offsets, which decide its secrets, and never by comparing the
 * secrets themselves, which may be long and many.
 */
function joinSpans(spans: readonly CredentialSpan[]): CredentialSpan[] {
  const joined: Array<{ start: number; secretStart: number; end: number; secrets: string[]; read: Set<string> }> = [];
  for (const span of [...spans].sort((left, right) => left.start - right.start)) {
    const offsets = `${span.start}:${span.end}:${span.secrets.length}`;
    const last = joined.at(-1);
    if (last === undefined || span.start >= last.end) {
      joined.push({ ...span, secrets: [...span.secrets], read: new Set([offsets]) });
      continue;
    }
    last.secretStart = Math.min(last.secretStart, span.secretStart);
    last.end = Math.max(last.end, span.end);
    if (last.read.has(offsets)) continue;
    last.read.add(offsets);
    last.secrets.push(...span.secrets);
  }
  return joined.map(({ start, secretStart, end, secrets }): CredentialSpan => ({ start, secretStart, end, secrets }));
}

/**
 * The spans of a string inside a JSON document that is not read as a
 * document of its own. Before documents were read one string at a time, the
 * colon after the first member's key paired with the last at sign, so
 * everything a string held before its last at sign was removed; no
 * credential may reappear. A string that opens like a document but is not
 * read as one (it does not parse, or it lies at the depth bound) keeps one
 * span from its start to its last at sign ({@link unreadDocumentSpans}),
 * which is also what a second pass over the redacted text finds. Any other
 * string without an at sign has no span; with one it gets the token rule's spans
 * and the userinfo of every authority a parser reads after two slashes,
 * which the token rule alone cannot see without a scheme colon and cannot
 * register for a bare token before a host port.
 */
function nestedStringSpans(text: string, valueStart: number, registering: boolean): CredentialSpan[] {
  // A placeholder opens an unread document here as any bracket does: this reading cannot tell one an earlier
  // step wrote from the same text in the input, and keeping the text after either let a later join read on
  // (Codex review rounds 18 to 21 on PR #1848; the post-removal case is pm-diqpnn's).
  if (documentOpenerEnd(text, valueStart) >= 0) return unreadDocumentSpans(text, valueStart);
  if (!AT_OR_ENCODED_AT.test(text)) return [];
  const spans = joinSpans([...wholeTokenSpans(text), ...authoritySpans(text)]);
  // Redaction needs where the spans lie; only the registry needs every spelling of their secrets.
  return registering ? withParserSecrets(text.slice(valueStart), spans) : spans;
}

/**
 * The one span of a string that opens like a JSON document and is not read
 * as one: from its start to its last at sign. The document's own strings
 * are not decoded here, so an at sign they spell as the JSON escape
 * `\u0040` ends the span as a written one does, behind however many
 * backslashes a document nested deeper doubles. No at sign, no span.
 */
function unreadDocumentSpans(text: string, valueStart: number): CredentialSpan[] {
  const at = Math.max(text.lastIndexOf("@"), lastEncodedAtIndex(text), text.lastIndexOf("\\u0040"));
  return at < 0 ? [] : [{ start: valueStart, secretStart: valueStart, end: at, secrets: [text.slice(valueStart, at)] }];
}

/**
 * The bases a string is resolved against, as a URL parser resolves a
 * reference. Against a special scheme an authority follows any run of
 * slashes and backslashes; against any other it follows exactly two slashes,
 * and a backslash behind them is userinfo. A string with a scheme of its own
 * is read the same against both, except that a parser reads a special scheme
 * equal to its base's as a relative reference, so the second base also gives
 * every special scheme its absolute reading (`https:token@host`).
 */
const PARSER_BASES = ["https://base.invalid/", "git://base.invalid/"] as const;

/**
 * The secret the platform's own URL parser reads from a string that is one
 * URL or one reference: the password, or the username when there is none.
 * Each is given as the parser reports it, which percent-encodes what the
 * userinfo may not hold as written, and percent-decoded, which is the text
 * itself.
 */
function parserSecrets(text: string): string[] {
  return PARSER_BASES.flatMap((base) => {
    const parsed = parsedReference(text, base);
    const secret = parsed?.password || parsed?.username;
    return secret ? [secret, percentDecoded(secret)] : [];
  });
}

/** A string as the platform's URL parser reads it against a base, or undefined when it reads no URL. One parse. */
function parsedReference(text: string, base: string): URL | undefined {
  try {
    return new URL(text, base);
  } catch {
    return undefined;
  }
}

/**
 * The spans of a string, the first of which also registers what the
 * platform's URL parser reads as the string's secret ({@link parserSecrets}).
 * The readings above find the userinfo in the text as written; this one asks
 * the parser that will send it, so what it reads from a whole string is
 * registered by construction, however the string spells its scheme, slashes
 * and userinfo. A string without a span has nothing to remove, and is not
 * parsed; nor is any string while a token is only redacted, which needs the
 * spans and not their secrets.
 */
function withParserSecrets(text: string, spans: CredentialSpan[]): CredentialSpan[] {
  const [first, ...rest] = spans;
  if (first === undefined) return spans;
  return [{ ...first, secrets: [...first.secrets, ...parserSecrets(text)] }, ...rest];
}

/**
 * The possible userinfo spans of one JSON string literal, in its written
 * text. The literal is judged as decoded ({@link tokenSpans}), so a
 * separator or scheme colon spelled as a JSON unicode escape still ends or
 * starts a span. A span starts and ends between escapes, so the redacted
 * literal stays valid JSON and decodes to the redacted string, which keeps
 * the rule idempotent. A secret written with an escape is registered as
 * decoded and as written, so an echo of either spelling is removed.
 */
function jsonLiteralSpans(written: string, depth: number, registering: boolean): CredentialSpan[] {
  if (!written.includes("\\")) return tokenSpans(written, depth, registering);
  // Decoding spells an at sign or its encoding only through a unicode escape, so a literal with neither
  // has no span and is not decoded: a long escaped log beside a credential cost a decoded copy and an
  // offset per unit in every reading (Codex review on PR #1848). An escape at any depth is a `\u` and four
  // hex digits as written here, so a Windows path's `\\users` is no escape.
  if (!AT_OR_ENCODED_AT.test(written) && !JSON_UNICODE_ESCAPE_SPELLING.test(written)) return [];
  const { decoded, offsetOf } = decodeJsonLiteral(written);
  // The spans are in order and apart, so their boundaries are asked about in order.
  return tokenSpans(decoded, depth, registering).map(({ start, secretStart, end, secrets }): CredentialSpan => {
    const startAt = offsetOf(start);
    const secretAt = offsetOf(secretStart);
    const endAt = offsetOf(end);
    const writtenSecret = written.slice(secretAt, endAt);
    return {
      start: startAt,
      secretStart: secretAt,
      end: endAt,
      secrets: secrets.includes(writtenSecret) ? secrets : [...secrets, writtenSecret],
    };
  });
}

/**
 * Each possible userinfo span of a token (start, and end exclusive at that
 * part's last `@`). A token that is one whole JSON object or array (an option
 * value such as `--gate-evidence '{"note":"see @scope/pkg"}'`, bare or after
 * an inline option's `=`) is judged one string literal at a time, keys
 * included ({@link jsonLiteralSpans}): the colon that separates a member's
 * key from its value is JSON structure, never a scheme separator, so it no
 * longer pairs with an `@` in some later string (pm-3f6rre). A credential
 * inside any one string keeps its span, a scheme-relative one included
 * ({@link nestedStringSpans}). A token that is no document keeps its one
 * conservative reading, exactly as before, and so does a string nested more
 * than {@link JSON_DOCUMENT_DEPTH} documents deep, from its own start.
 */
/**
 * How a JSON string starts an escape that can spell the separator, which only
 * the decoded reading sees. A document inside a document can spell the
 * escape's own backslash this way too, so the start of any such escape is the
 * one sign every depth shares.
 */
const JSON_UNICODE_ESCAPE = "\\u";

/**
 * Whether the text holds an at sign, an encoded at sign or a unicode escape
 * spelling (as {@link JSON_UNICODE_ESCAPE_SPELLING}) in `[start, end)`, for
 * the string literals of a JSON text, asked about in order: one forward scan
 * finds each next mark, so a document of many strings is read once and no
 * string is copied to be tested. A literal ends at a quote, which no mark
 * holds, so a mark found inside it lies wholly inside, and a literal without
 * one is never decoded (Codex review on PR #1848: half a million `\\users`
 * members were each cut out and rebuilt).
 */
function markWithin(text: string): (start: number, end: number) => boolean {
  const marks = /@|%\^?40|\\u[\dA-Fa-f]{4}/giu;
  // The first mark at or after the last start asked about: -1 for none, -2 before the first question.
  let mark = -2;
  return (start, end) => {
    if (mark === -2 || (mark >= 0 && mark < start)) {
      marks.lastIndex = start;
      mark = marks.exec(text)?.index ?? -1;
    }
    return mark >= 0 && mark < end;
  };
}

/**
 * A JSON unicode escape as written at any depth: a `\u` and four hex digits.
 * A deeper escape doubles only its backslash, and a digit or the `u` written
 * as an escape of its own is one of these too.
 */
const JSON_UNICODE_ESCAPE_SPELLING = /\\u[\dA-Fa-f]{4}/u;

function tokenSpans(token: string, depth = 0, registering = false): CredentialSpan[] {
  return [...tokenSpanSequence(token, depth, registering)];
}

/**
 * {@link tokenSpans}, one span at a time, so a reader that replaces them as
 * they come never holds a document's spans at once: a dense document of
 * 300k credentials held one span, one bound pair and two parts for each
 * (Codex review on PR #1848).
 */
function* tokenSpanSequence(token: string, depth = 0, registering = false): Generator<CredentialSpan> {
  const separatorWritten = AT_OR_ENCODED_AT.test(token);
  if (!separatorWritten && !token.includes(JSON_UNICODE_ESCAPE)) return;
  const valueStart = INLINE_OPTION_PREFIX.exec(token)?.[0].length ?? 0;
  const value = valueStart === 0 ? token : token.slice(valueStart);
  const literals = depth < JSON_DOCUMENT_DEPTH ? jsonStringLiterals(value) : undefined;
  if (literals !== undefined) {
    const marked = markWithin(value);
    for (const [literalStart, literalEnd] of literals) {
      // A string with no at sign, encoded at sign or unicode escape has no span, so it is not cut out.
      if (!marked(literalStart, literalEnd)) continue;
      const at = valueStart + literalStart;
      for (const { start, secretStart, end, secrets } of jsonLiteralSpans(value.slice(literalStart, literalEnd), depth + 1, registering)) {
        yield { start: at + start, secretStart: at + secretStart, end: at + end, secrets };
      }
    }
    return;
  }
  if (depth > 0) yield* nestedStringSpans(token, valueStart, registering);
  else if (separatorWritten) yield* wholeTokenSpans(token);
}

/** Most passes one token is given to settle; every pass only removes text, so stopping early never reveals any. */
const REDACTION_PASSES = 4;

/** Most passes free text is given to settle ({@link redactUrlUserinfoInText}); a pass runs only while the last one changed the text. */
const TEXT_REDACTION_PASSES = 16;

/**
 * Most rounds of fragment removal and the URL rule that free text with a
 * carried invocation is given to settle ({@link redactUrlCredentialsInText}).
 * Every input of the differential settles within two; the bound keeps the
 * cost linear in the text where a chain of placeholder-completed matches
 * would otherwise take a round per character.
 */
const SETTLE_ROUNDS = 4;

/**
 * Remove every span of one token that could be URL userinfo. Any URL a parser
 * accepts has a `:` after its scheme, and userinfo always ends at an `@`, so
 * a URL's userinfo lies inside the span between its first `:` and its last
 * `@`; a token whose only colons before that `@` end Windows drive prefixes
 * is a path and has no span (GH-1847). Replacing that whole span (after any scheme slashes) is complete for
 * every spelling a parser normalizes: backslash authorities, tabs inside a
 * scheme, wrapper chains such as `git+https:` or `npm:`, inline `--flag=value`
 * tokens and single-label or `host:port` authorities. In a token with blanks
 * the span starts after its longest provably public prefix ({@link urlStarts}),
 * so a public URL before a separate credential URL survives (pm-gh1799). Only a URL that
 * provably holds no userinfo is left alone, such as a scoped-package or blob
 * URL, and a JSON document is judged one string at a time (see
 * {@link tokenSpans}). The remaining cost is deliberate: prose such as `Reminder: ping @bob`
 * or `alias@npm:@scope/pkg@1.0.0` is treated as possible userinfo. Such a
 * token is redacted in refusal output, and its invocation's refusals withhold
 * executable retries. The rule is idempotent: it is applied until the token
 * no longer changes.
 */
export function redactUrlCredentialsInToken(token: string): string {
  return oneRedaction(redactToken, token);
}

/** {@link redactUrlCredentialsInToken} inside its redaction. */
function redactToken(token: string): string {
  // Inside a JSON document a replaced span can take the slash that ended an authority with it, so a
  // further pass would read on into the host. The passes repeat until the text is stable, which is what
  // makes the rule idempotent there too; each pass only removes text, and a token settles in two or three.
  let current = token;
  for (let pass = 0; pass < REDACTION_PASSES; pass += 1) {
    const next = replaceSpans(current, tokenSpanSequence(current));
    if (next === current) break;
    current = next;
  }
  return current;
}

/** The text with each of its ascending spans replaced by the placeholder. */
function replaceSpans(text: string, spans: Iterable<SpanBounds>): string {
  return replaceSpansTraced(text, spans, false).text;
}

/** A span's bounds: a credential span, or a start and an end exclusive. */
type SpanBounds = Span | { readonly start: number; readonly end: number };

/**
 * {@link replaceSpans}, with the replaced text's runs where `traced` is set:
 * each kept stretch traces back to the text, each placeholder to none. The
 * spans are read once, as they come, and the parts fold as they come
 * ({@link TextParts}).
 */
function replaceSpansTraced(text: string, spans: Iterable<SpanBounds>, traced: boolean, keeps?: KeptStretches): TracedReplacement {
  const parts = new TextParts();
  const runs: Runs = [];
  let cursor = 0;
  let replaced = false;
  const removesKept = keeps === undefined ? undefined : removesAnyOf(keeps);
  let lost = false;
  for (const span of spans) {
    const start = "start" in span ? span.start : span[0];
    const end = "start" in span ? span.end : span[1];
    lost ||= removesKept?.(start, end) === true;
    parts.push(text.slice(cursor, start));
    parts.push(URL_CREDENTIAL_PLACEHOLDER);
    if (traced) {
      appendRun(runs, start - cursor, cursor);
      appendRun(runs, URL_CREDENTIAL_PLACEHOLDER.length, -1);
    }
    cursor = end;
    replaced = true;
  }
  if (!replaced) return { text };
  parts.push(text.slice(cursor));
  // Spans that each already spell the placeholder leave the text as it was, which is then taken as it is: a
  // joined copy of a 32 MiB document was built only to be found equal (Codex review round 49 on PR #1848).
  if (parts.spells(text)) return { text };
  // A replacement that removes a unit `keeps` holds is never built: no reading that takes it is chosen.
  if (lost) return { text, lost: true };
  if (traced) appendRun(runs, text.length - cursor, cursor);
  return { text: parts.join(), runs };
}

/**
 * What {@link replaceSpansTraced} gives: the replaced text and its runs, or,
 * where a span removed a unit the caller's `keeps` holds, `lost` and the text
 * as it was read, the replacement never built.
 */
interface TracedReplacement {
  readonly text: string;
  readonly runs?: Runs;
  readonly lost?: true;
}

/** Whether a span, among spans given in ascending order, removes any unit of `keeps`. */
function removesAnyOf(keeps: KeptStretches): (start: number, end: number) => boolean {
  let at = 0;
  return (start, end) => {
    while (at < keeps.length && keeps[at + 1]! <= start) at += 2;
    return start < end && at < keeps.length && keeps[at]! < end;
  };
}

/**
 * Remove URL userinfo from one identity value (author, assignee, claim
 * principal) judged as a whole, so whitespace inside the userinfo cannot split
 * it into harmless-looking words. An identity never needs a credential
 * (GH-1707).
 */
export function redactIdentityCredentials(identity: string): string {
  return replaceSpans(identity, wholeValueSpans(identity));
}

/** Identity fields a write may set from runtime or registered field values. */
const IDENTITY_FIELDS = ["author", "assignee", "claim_principal"] as const;

/** Return a copy of a record with every string identity field redacted, for echoing data an older version stored. */
export function redactIdentityFields<T extends object>(values: T): T {
  const redacted: Record<string, unknown> = { ...(values as Record<string, unknown>) };
  for (const field of IDENTITY_FIELDS) {
    if (typeof redacted[field] === "string") redacted[field] = redactIdentityCredentials(redacted[field]);
  }
  return redacted as T;
}

/**
 * Refuse an identity that carries URL userinfo before anything is stored
 * (GH-1707). An identity never needs a credential, and stripping it would
 * collapse distinct identities that differ only in userinfo into one
 * principal. The refusal names the source but never echoes the value.
 */
export function assertIdentityWithoutUrlCredentials(identity: unknown, source: string): void {
  if (typeof identity !== "string" || wholeValueSpans(identity.trim()).length === 0) return;
  throw new PmCliError(
    `${source} must not carry URL credentials: an identity is a name, never a credential.`,
    EXIT_CODE.USAGE,
    {
      code: "invalid_argument_value",
      field: source,
      // No credential-shaped sample here: redaction would rewrite it and report a removed credential.
      required: `Set ${source} to a plain name such as agent-a, with no URL userinfo (no user, password or token before the host).`,
      nextSteps: [`Rerun with ${source} set to a plain name.`],
      url_credentials_rejected: { source },
    },
  );
}

/** Parse an identity a structured entry asserts (`author=` in a seed), refusing URL userinfo. */
export function parseIdentityOption(value: string | undefined, source: string): string | undefined {
  assertIdentityWithoutUrlCredentials(value, source);
  return value;
}

/**
 * The identities item metadata records inside built-in collections, as
 * collection key plus entry path (pm-ziv9yb). Only these locations are read as
 * principals; an `author` key anywhere else, such as in a linked test's
 * `assert_json_field_equals` map, is ordinary data and is never judged.
 */
const NESTED_IDENTITY_PATHS: readonly (readonly [string, ...string[]])[] = [
  ["comments", "author"],
  ["notes", "author"],
  ["learnings", "author"],
  ["dependencies", "author"],
  ["plan_decisions", "author"],
  ["plan_discoveries", "author"],
  ["plan_steps", "owner"],
  ["tests", "provenance", "author"],
  ["tests", "updated_by"],
];

/** Deepest nesting walked inside a non-string value stored at an identity location. */
const IDENTITY_VALUE_DEPTH = 4;

/** Judge an identity location; a container stored there is identity data throughout, to a bounded depth. */
function assertIdentityValueWithoutUrlCredentials(value: unknown, source: string, depth = 0): void {
  if (typeof value === "string") {
    assertIdentityWithoutUrlCredentials(value, source);
    return;
  }
  if (depth >= IDENTITY_VALUE_DEPTH || typeof value !== "object" || value === null) return;
  for (const entry of Object.values(value)) assertIdentityValueWithoutUrlCredentials(entry, source, depth + 1);
}

/** Read one entry path, or undefined when any segment is absent or not a record. */
function readEntryPath(entry: unknown, path: readonly string[]): unknown {
  let node = entry;
  for (const key of path) {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/**
 * Refuse URL userinfo at every identity location of item metadata or runtime
 * and registered field values: the top-level identity fields and the declared
 * entry paths of built-in collections, such as a runtime array field mapped
 * onto `comments` (pm-ziv9yb).
 */
export function assertIdentityFieldsWithoutUrlCredentials(values: object): void {
  const record = values as Record<string, unknown>;
  for (const field of IDENTITY_FIELDS) assertIdentityValueWithoutUrlCredentials(record[field], field);
  for (const [collection, ...path] of NESTED_IDENTITY_PATHS) {
    const entries = record[collection];
    if (!Array.isArray(entries)) continue;
    entries.forEach((entry, index) => {
      assertIdentityValueWithoutUrlCredentials(readEntryPath(entry, path), `${collection}[${index}].${path.join(".")}`);
    });
  }
}

/** Apply {@link redactIdentityCredentials} to a string option and pass any other value through unchanged. */
export function redactOptionalIdentityCredentials<T>(value: T): T {
  return (typeof value === "string" ? redactIdentityCredentials(value) : value) as T;
}

/**
 * Shortest secret fragment the registry matches. A producer that cuts a
 * secret into pieces (at a comma, at whitespace, by truncation) can expose at
 * most this many minus one consecutive characters of it. Six keeps ordinary
 * guidance words from colliding with dictionary-like passwords.
 */
const MIN_FRAGMENT_LENGTH = 6;
/**
 * Upper bound on registered fragments. A longer secret is registered at
 * aligned positions with a wider fragment instead, so its protection
 * degrades by a bounded number of characters rather than being dropped.
 */
const MAX_REGISTERED_FRAGMENTS = 65_536;

interface InvocationCredentials {
  carried: boolean;
  /** Lower-cased fragments of every userinfo secret and its escaped spellings. */
  fragments: ReadonlySet<string>;
  /** Width of every registered fragment and of the matching window. */
  fragmentLength: number;
  /**
   * Secrets shorter than one fragment that the word rule cannot reach because
   * they contain whitespace, by length, so a text is read once per length
   * however many secrets the invocation registered.
   */
  shortSpellings: ReadonlyMap<number, ReadonlySet<string>>;
}

const NO_INVOCATION: InvocationCredentials = { carried: false, fragments: new Set(), fragmentLength: MIN_FRAGMENT_LENGTH, shortSpellings: new Map() };
// Overlapping in-process invocations each keep their own registration.
const invocations = new AsyncLocalStorage<InvocationCredentials>();

/** A unit lowercasing can change: below U+00C0 only `A` to `Z` change, and every unit from it on is counted. */
const CASED_UNIT = /[A-Z\u00C0-\uFFFF]/;

/** Lower-case per UTF-16 unit so indexes stay aligned with the original text. */
function lowerPreservingLength(text: string): string {
  // A text with no unit lowercasing changes is its own lowered form: lowercasing copies even such a text, and
  // a 48 MiB document was copied for a fragment it never held (Codex review round 51 on PR #1848).
  if (!CASED_UNIT.test(text)) return text;
  // Fold every sigma to one form first: lowercasing picks final sigma from the
  // letters around it, and removing a fragment changes those letters, so the
  // next call would match what this one did not.
  const folded = text.replaceAll(/[\u03A3\u03C2]/gu, "\u03C3");
  const lowered = folded.toLowerCase();
  if (lowered.length === folded.length) return lowered;
  let result = "";
  for (const unit of folded) {
    const lower = unit.toLowerCase();
    result += lower.length === unit.length ? lower : unit;
  }
  return result;
}

/** Every spelling a span takes in raw text, in each rendered shell dialect's quoting, and each of those again inside a JSON string. */
function spanSpellings(span: string): string[] {
  // A span always precedes the token's `@`, so no trailing backslash doubling applies.
  const windowsQuoted = quoteWindowsCommandArg(`${span}@`);
  const shellSpellings = [
    span,
    span.replaceAll(/(["\\$`])/gu, "\\$1"),
    span.replaceAll("'", "'\\''"),
    windowsQuoted.slice(1, -2),
    // cmd.exe caret form: drop the escaped opening quote (`^"`) and the trailing `@^"`.
    escapeCmdMetacharacters(windowsQuoted).slice(2, -3),
    escapePowerShellSingleQuotes(span),
  ];
  // No spelling includes the separator: the URL rule reads `@`, `%40` and cmd's `%^40` itself, and a
  // registered run that removed the separator first would hide the userinfo end from it (GH-1774).
  return [...shellSpellings, ...shellSpellings.map((spelling) => JSON.stringify(spelling).slice(1, -1))];
}

/** Where a userinfo's secret starts: after its first colon when a password follows, else at its start (a bare token). */
function userinfoSecretStart(userinfo: string): number {
  const colon = userinfo.indexOf(":");
  return colon >= 0 && colon < userinfo.length - 1 ? colon + 1 : 0;
}

/**
 * The lower-cased spellings of every secret the invocation's tokens may
 * carry, and whether any carried one. Each span registers its own secret
 * (pm-gh1799): the password, or a bare token's whole userinfo, of that span
 * alone. A token without a split registers byte for byte what main does.
 * After a public prefix is split off, the later URL registers exactly what
 * it registers when given alone, so its folding, fragment grid and
 * exact-match entries are the same, and the prefix is never registered. A
 * string inside a JSON document registers what it registers as a token of
 * its own, as the string decodes (pm-3f6rre).
 */
function invocationSecretSpellings(argv: readonly string[]): { carried: boolean; spellings: string[] } {
  const unique = new Set<string>();
  let carried = false;
  for (const token of argv) {
    for (const { secrets } of tokenSpans(token, 0, true)) {
      carried = true;
      for (const secret of secrets) {
        for (const spelling of spanSpellings(secret)) unique.add(lowerPreservingLength(spelling));
      }
    }
  }
  return { carried, spellings: [...unique] };
}

function describeInvocation(argv: readonly string[]): InvocationCredentials {
  const { carried, spellings } = invocationSecretSpellings(argv);
  // Fragments start every `stride` positions and are at least `stride` wide, so
  // consecutive matches still chain across any echoed run. A run then exposes
  // at most fragmentLength + stride - 2 characters, which is 5 for stride 1.
  // Each spelling also adds one tail fragment, counted so the cap holds exactly.
  const positions = spellings.reduce((total, spelling) => total + Math.max(0, spelling.length - MIN_FRAGMENT_LENGTH + 1) + 1, 0);
  const stride = Math.max(1, Math.ceil(positions / MAX_REGISTERED_FRAGMENTS));
  const fragmentLength = Math.max(MIN_FRAGMENT_LENGTH, stride);
  const fragments = new Set<string>();
  const shortSpellings = new Map<number, Set<string>>();
  for (const spelling of spellings) {
    // White space alone is no secret: registered, it would remove every blank of every message (`file.txt: note: @x`).
    if (!/\S/u.test(spelling)) continue;
    if (spelling.length < fragmentLength) {
      // A secret shorter than MIN_FRAGMENT_LENGTH without whitespace is whole inside
      // one word, where the word rule removes it; anything longer, or containing
      // whitespace, is matched whole even after the stride widened the fragments.
      if (spelling.length >= MIN_FRAGMENT_LENGTH || /\s/u.test(spelling)) {
        shortSpellings.set(spelling.length, (shortSpellings.get(spelling.length) ?? new Set<string>()).add(spelling));
      }
      continue;
    }
    for (let index = 0; index + fragmentLength <= spelling.length; index += stride) {
      fragments.add(spelling.slice(index, index + fragmentLength));
    }
    fragments.add(spelling.slice(-fragmentLength));
  }
  return { carried, fragments, fragmentLength, shortSpellings };
}

/** Up to this many spellings of one length are each searched for directly, which a native search does far faster than a lookup at every offset. */
const DIRECT_SEARCH_SPELLINGS = 64;

/**
 * Visit every occurrence of the spellings of one length: the registered
 * fragments, or the short spellings of one length. A few spellings are each
 * searched for directly, so an invocation with one secret of every length
 * costs what it always did, and a fragment absent from a long text is not
 * looked up at every offset (Codex review round 51 on PR #1848: 48 million
 * slices of a document a secret never appeared in). A large group is looked
 * up in one read of the text instead, so the cost does not grow with the
 * number of registered secrets.
 */
function forEachSpelling(lowered: string, length: number, spellings: ReadonlySet<string>, visit: (start: number, end: number) => void): void {
  if (spellings.size <= DIRECT_SEARCH_SPELLINGS) {
    for (const spelling of spellings) {
      for (let index = lowered.indexOf(spelling); index >= 0; index = lowered.indexOf(spelling, index + 1)) visit(index, index + length);
    }
    return;
  }
  for (let index = 0; index + length <= lowered.length; index += 1) {
    if (spellings.has(lowered.slice(index, index + length))) visit(index, index + length);
  }
}

/** Whether an invocation registered no fragment and no short spelling, so that no text of it matches one. */
function registersNothing(invocation: InvocationCredentials): boolean {
  return invocation.fragments.size === 0 && invocation.shortSpellings.size === 0;
}

/** Visit every registered fragment and short spelling that occurs in the lowered text, as a start and an end. */
function forEachRegisteredMatch(lowered: string, invocation: InvocationCredentials, visit: (start: number, end: number) => void): void {
  forEachSpelling(lowered, invocation.fragmentLength, invocation.fragments, visit);
  for (const [length, spellings] of invocation.shortSpellings) forEachSpelling(lowered, length, spellings, visit);
}

/**
 * Cover again each match that keeping a document's structure, and its own
 * placeholders, left with no unit removed. A secret spelled only in a
 * document's quotes and punctuation (`[[[]]]`, `["",[]]`), or in those and the
 * placeholder's spelling (`["","[redacted]",""]`), would otherwise survive
 * whole, where 2026.12.12 removed it (Greptile, CodeRabbit and Codex review
 * round 32 on PR #1848). Every unit of such a match is removed except a
 * placeholder's, which is never replaced. Structure is kept only where the same
 * match still loses a unit, which keeps the bound of at most fragmentLength - 1
 * consecutive secret characters.
 */
function coverWhollyKeptMatches(lowered: string, invocation: InvocationCredentials, covered: Uint8Array, placeholders: Uint8Array): void {
  // Each match is judged against the result of both exemptions, never against a match covered again here.
  // The matches are found again rather than kept, so a dense echo costs no memory per match (CodeRabbit on PR #1848).
  const kept = covered.slice();
  forEachRegisteredMatch(lowered, invocation, (start, end) => {
    if (kept.subarray(start, end).includes(1)) return;
    for (let unit = start; unit < end; unit += 1) {
      if (!placeholders[unit]) covered[unit] = 1;
    }
  });
}

/** The most candidate spans a JSON reader is asked about per text, which keeps the cost linear. */
const JSON_SPAN_ATTEMPTS = 16;

/**
 * The bracketed spans of the text that pass `test` and that the walk in
 * {@link jsonDocumentSpans} can reach, each `[start, end)`, found in one pass
 * that skips brackets inside JSON strings. The walk asks about spans
 * outermost first and at most {@link JSON_SPAN_ATTEMPTS} times, and it asks
 * about every eligible span around a span, and every outermost eligible span
 * before it, first. So a span with that many of them is never reached and is
 * not kept, an ineligible span is never kept, and what is kept stays bounded
 * however many brackets the text holds (CodeRabbit on PR #1848: a pair per
 * bracket span held 181 MiB for two million of them).
 */
function reachableSpans(text: string, test: SpanTest): Array<[number, number]> {
  const scan: SpanScan = { open: new ChunkedIntStack(), candidates: 0, levels: [], kept: [], outermost: 0, inString: false, test };
  for (let index = 0; index < text.length; index += 1) index = scanSpanUnit(text, index, scan);
  return scan.kept.flatMap((root) => root.spans.map(([start, end]): [number, number] => [start, end])).sort((left, right) => left[0] - right[0]);
}

/**
 * Which bracketed spans a caller reads as documents: `opens` judges where a
 * span starts, when its bracket opens, and `closes` the whole span, when it
 * closes, so in order of its end.
 */
interface SpanTest {
  readonly opens: (begin: number) => boolean;
  readonly closes: (begin: number, end: number) => boolean;
}

/** Every bracketed span. */
const EVERY_SPAN: SpanTest = { opens: () => true, closes: () => true };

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
class ChunkedIntStack {
  private readonly chunks: Int32Array[] = [];
  /** The chunk that holds the innermost entry, and how many entries it holds. */
  private chunk = 0;
  private filled = 0;
  size = 0;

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

/** Whether a JSON reader accepts the text as one value, judged as a token's is ({@link parsesAsJsonDocument}). */
function isJsonValue(text: string): boolean {
  return parsesAsJsonDocument(text);
}

/**
 * Whether a text that opens with a bracket closes that bracket at its end,
 * JSON blanks aside; a text that opens otherwise is left to the JSON reader.
 * A whole text whose first bracket closes before its end, prose or another
 * document after it, cannot be one value, so the syntax reader is not asked
 * about it (Codex review on PR #1848: a parse built every member of the
 * document before failing). Brackets are counted outside strings, as a JSON
 * reader reads them,
 * so every text the reader accepts passes; the count stops where the first
 * bracket closes.
 */
function closesAsOpened(text: string): boolean {
  if (text[0] !== "{" && text[0] !== "[") return true;
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') index = closingQuote(text, index);
    else if (char === "{" || char === "[") depth += 1;
    else if ((char === "}" || char === "]") && --depth === 0) return onlyJsonBlanksFrom(text, index + 1);
  }
  return false;
}

/** Whether only JSON blanks follow `from`. */
function onlyJsonBlanksFrom(text: string, from: number): boolean {
  for (let index = from; index < text.length; index += 1) if (!JSON_BLANKS.includes(text[index]!)) return false;
  return true;
}

/** The blanks a JSON reader skips between tokens. */
const JSON_BLANKS = " \t\n\r";

/**
 * The parts of the text a JSON reader accepts: the whole text when it is one
 * value, else each outermost bracketed span that is one, the outermost first.
 * `eligible` narrows the candidates before any is parsed.
 */
function jsonDocumentSpans(text: string, eligible: SpanTest = EVERY_SPAN): Array<[number, number]> {
  if (eligible.opens(0) && eligible.closes(0, text.length) && closesAsOpened(text) && isJsonValue(text)) return [[0, text.length]];
  // Each opening bracket starts at most one span, so ordering by start puts an outer span before those inside it.
  // Only eligible spans spend the bounded parse attempts (Codex review round 14 on PR #1848).
  const candidates = reachableSpans(text, eligible);
  const documents: Array<[number, number]> = [];
  let attempts = 0;
  for (const [begin, end] of candidates) {
    if (attempts >= JSON_SPAN_ATTEMPTS) break;
    if (begin < (documents.at(-1)?.[1] ?? 0)) continue;
    attempts += 1;
    if (isJsonValue(text.slice(begin, end))) documents.push([begin, end]);
  }
  return documents;
}

/**
 * Keep the structure of each JSON document in the text, a whole-text one or
 * one inside prose: its quotes and the punctuation between its members are
 * not replaced unless a whole match is made of them, and an escape sequence
 * is replaced whole or not at all. A match that
 * took a quote or a comma joined the document's members, and the next URL
 * pass then read the damaged document as one word and removed public members
 * (Codex review rounds 10 and 11 on PR #1848). A JSON reader decides what a
 * document is, so other text, a Windows path included, is matched as before.
 */
function keepJsonStructure(text: string, covered: Uint8Array): boolean {
  let cleared = false;
  for (const [begin, end] of jsonDocumentSpans(text)) cleared = keepDocumentStructure(text, covered, begin, end) || cleared;
  return cleared;
}

/** The punctuation of a JSON document outside its strings: what separates its members. */
const JSON_PUNCTUATION = ",:{}[]";

/**
 * {@link keepJsonStructure} for the one document at `[begin, end)`: its quotes
 * and punctuation are kept, while a number, literal or string content that
 * repeats a secret is still removed. Whether it uncovered a covered unit is
 * returned.
 */
function keepDocumentStructure(text: string, covered: Uint8Array, begin: number, end: number): boolean {
  let inside = false;
  let cleared = false;
  for (let index = begin; index < end; ) {
    const char = text.charAt(index);
    const width = inside && char === "\\" ? escapeWidth(text, index) : 1;
    if (char === '"' || (!inside && JSON_PUNCTUATION.includes(char))) {
      if (char === '"') inside = !inside;
      cleared ||= covered[index] === 1;
      covered[index] = 0;
    } else if (width > 1 && covered.subarray(index, index + width).includes(1)) {
      covered.fill(1, index, index + width);
    }
    index += width;
  }
  return cleared;
}

/**
 * How many units of a JSON string's escape start at `index`: a surrogate pair
 * written as two `\u` escapes is one unit, so a removal never leaves either
 * half alone (Codex review round 20 on PR #1848).
 */
function escapeWidth(text: string, index: number): number {
  if (text[index + 1] !== "u") return 2;
  return /^\\u[dD][89abAB][\da-fA-F]{2}\\u[dD][c-fC-F][\da-fA-F]{2}/u.test(text.slice(index, index + 12)) ? 12 : 6;
}

/** Whether a UTF-16 unit is the high or the low half of a surrogate pair. */
function isSurrogateHalf(unit: number, high: boolean): boolean {
  return high ? unit >= 0xd800 && unit <= 0xdbff : unit >= 0xdc00 && unit <= 0xdfff;
}

/**
 * Replace every maximal run covered by a registered fragment or short spelling
 * with the placeholder. Matching reads the whole text, so a secret that holds
 * the placeholder's own spelling is still matched whole, but the characters of
 * a placeholder are never replaced (`[redacted]` holds `redacted`). A
 * placeholder this inserts can complete a match beside it (`test[r`), which
 * {@link redactUrlCredentialsInText} settles by repeating.
 */
function removeRegisteredFragments(text: string, invocation: InvocationCredentials): string {
  const covered = registeredFragmentCover(text, invocation);
  if (covered === undefined) return text;
  // Each kept stretch is copied whole: unit by unit, six million kept placeholder units took 350 MiB (Codex
  // review round 48 on PR #1848).
  const parts = new TextParts();
  for (let index = 0; index < text.length; ) {
    let end = index + 1;
    while (end < text.length && covered[end] === covered[index]) end += 1;
    parts.push(covered[index] ? URL_CREDENTIAL_PLACEHOLDER : text.slice(index, end));
    index = end;
  }
  return parts.join();
}

/** {@link removeRegisteredFragments} with its runs. */
function readRegisteredFragments(text: string, invocation: InvocationCredentials): Reading {
  const covered = registeredFragmentCover(text, invocation);
  if (covered === undefined) return { text };
  const builder = new ReadingBuilder();
  for (let index = 0; index < text.length; ) {
    let end = index + 1;
    while (end < text.length && covered[end] === covered[index]) end += 1;
    if (covered[index]) builder.placeholder();
    else builder.keep(text, index, end);
    index = end;
  }
  return builder.build();
}

/** Which units of a text {@link removeRegisteredFragments} removes, or nothing where no fragment matches. */
function registeredFragmentCover(text: string, invocation: InvocationCredentials): Uint8Array | undefined {
  // An invocation that registered no fragment and no short spelling matches nothing, so its text is never
  // lowered or read unit by unit: a 32 MiB document was read so twice (Codex review round 49 on PR #1848).
  if (registersNothing(invocation)) return undefined;
  const lowered = lowerPreservingLength(text);
  const covered = new Uint8Array(text.length);
  let found = false;
  forEachRegisteredMatch(lowered, invocation, (start, end) => {
    covered.fill(1, start, end);
    found = true;
  });
  if (!found) return undefined;
  let cleared = keepJsonStructure(text, covered);
  const placeholders = new Uint8Array(text.length);
  for (let at = text.indexOf(URL_CREDENTIAL_PLACEHOLDER); at >= 0; at = text.indexOf(URL_CREDENTIAL_PLACEHOLDER, at + 1)) {
    placeholders.fill(1, at, at + URL_CREDENTIAL_PLACEHOLDER.length);
    cleared ||= covered.subarray(at, at + URL_CREDENTIAL_PLACEHOLDER.length).includes(1);
    covered.fill(0, at, at + URL_CREDENTIAL_PLACEHOLDER.length);
  }
  // Only an exemption that uncovered a covered unit can leave a match whole, so without one no second scan
  // is needed. Escape widening only adds units, so a count could hide a clearing (CodeRabbit on PR #1848).
  if (cleared) coverWhollyKeptMatches(lowered, invocation, covered, placeholders);
  // A run never ends inside a surrogate pair: its lone half would be malformed text.
  for (let index = 1; index < text.length; index += 1) {
    if (covered[index] !== covered[index - 1] && isSurrogateHalf(text.charCodeAt(index - 1), true) && isSurrogateHalf(text.charCodeAt(index), false)) {
      covered.fill(1, index - 1, index + 1);
    }
  }
  // Where the exemptions left no unit covered, nothing is removed, so the text is not rebuilt (Codex review on
  // PR #1848: three million placeholder units were copied one by one).
  return covered.includes(1) ? covered : undefined;
}

/**
 * Run one invocation with its URL userinfo registered. Producers may echo a
 * userinfo split at whitespace or commas, truncated, re-cased or escaped,
 * and the word rule only sees whole tokens. So inside this scope the text
 * rule also removes every run of text that shares a six-character fragment
 * with a registered secret (the password, or a bare token's whole userinfo)
 * or its shell or JSON escaping. Whatever a producer does, at most five
 * consecutive secret characters can survive while the invocation's secrets
 * fit the fragment budget; beyond it the bound widens to
 * fragmentLength + stride - 2.
 * The registration is invisible outside the scope.
 */
export function runWithUrlCredentialInvocation<T>(argv: readonly string[], run: () => T): T {
  return invocations.run(describeInvocation(argv), run);
}

/** Whether the running invocation carried any possible URL userinfo. */
export function invocationCarriesUrlCredentials(): boolean {
  return (invocations.getStore() ?? NO_INVOCATION).carried;
}

/** Most words after the opening word that one whitespace-bearing userinfo may span. */
const SPACED_USERINFO_MAX_WORDS = 16;
/** Code units after the opening word within which the separator of a whitespace-bearing userinfo must start. */
const SPACED_USERINFO_MAX_LENGTH = 512;
/** A `host:port` authority of a dotted host or `localhost`, never userinfo; read only for a DNS-length head. */
const HOST_PORT = /^(?:(?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+|localhost):\d+$/iu;
/** Longest head judged as a host and port: a DNS name, a colon and a port. */
const HOST_PORT_MAX_LENGTH = 260;
/** The delimiter that closes a URL a quote, backtick, angle bracket, parenthesis or square bracket opened in prose. */
const URL_CLOSERS: Readonly<Record<string, string>> = { "\"": "\"", "'": "'", "`": "`", "<": ">", "(": ")", "[": "]" };

/** An opening of a whitespace-bearing userinfo: its kind, the delimiter that closes its URL, and whether its scheme is special. */
interface SpacedOpening {
  kind: "user" | "label" | "pending";
  closer: string | undefined;
  /** A WHATWG special scheme, whose authority a `/` or `\\` ends; any other (`ssh:`) reads userinfo across them, as OpenSSH does. */
  special: boolean;
}

/** WHATWG special schemes, whose authority ends at a slash or backslash. */
const SPECIAL_SCHEMES = new Set(["http", "https", "ws", "wss", "ftp", "file"]);

/**
 * How a word opens a URL authority whose userinfo may go on past whitespace
 * (GH-1773), or undefined. The scheme separator is the last `:` that
 * authority slashes follow (any number, as special schemes normalize them),
 * so a compact JSON field name before it (`{"url":"https://…`) is skipped and
 * a URL nested in another one's query is the one judged. When a quote,
 * backtick, angle bracket, parenthesis or square bracket directly precedes the
 * scheme (a Markdown link destination), its closing delimiter ends the URL;
 * any other quote is data
 * (`https://ci:O'Brian Pass@host`). The authority after the slashes must hold
 * no path, no closing delimiter and be no bracketed IPv6 host. It opens with
 * `user` when the authority, up to a query or fragment, holds a `:` and is no
 * dotted or `localhost` `host:port` (`https://user:pass`, `https://ci:123456`,
 * `https://ci:pa%40ss`). It opens with `label` when that part holds no `:`,
 * `@` or `%40` (`https://service`, `https://jane.doe`, `https://build%2Dteam`):
 * a spaced username, whose password colon must come in a later word. A colon
 * only inside a query (`https://example.com?t=12:30`) never makes a `user`
 * opening, and a word that ends with its slashes is `pending`: its authority
 * starts in the next word (`https://` then a tab).
 */
function spacedUserinfoOpening(word: string, droppedBlankAfter = false): SpacedOpening | undefined {
  // The last scheme in the word, so a URL nested in another one's query (`…?next=https://u:p`) is judged.
  const colon = lastSchemeSeparator(word);
  if (colon < 0) return undefined;
  const schemeStart = schemeStartBefore(word, colon);
  // A one-letter scheme is a Windows drive (`C:/Temp`), never a URL.
  if (colon - schemeStart < 2) return undefined;
  const closer = URL_CLOSERS[word[schemeStart - 1] ?? ""];
  const special = SPECIAL_SCHEMES.has(word.slice(schemeStart, colon).toLowerCase());
  let start = colon + 1;
  while (start < word.length && (word[start] === "/" || word[start] === "\\")) start += 1;
  if (start === word.length) return { kind: "pending", closer, special };
  const authority = neutralizeEscapedQuotes(word.slice(start), closer);
  // A special scheme's authority ends at a path, query or fragment, so no later word can hold its userinfo.
  if (authority.startsWith("[") || (special && /[/\\?#]/u.test(authority)) || closingDelimiterAt(authority, closer) >= 0) return undefined;
  // A special scheme's authority with a query or fragment was refused above; OpenSSH reads userinfo across them.
  const kind = authorityOpening(authority, droppedBlankAfter);
  return kind === undefined ? undefined : { kind, closer, special };
}

/** Closers that only end a URL at the end of a word, after which only punctuation or emphasis follows; inside a word they are data (`pa)ss`). */
const WORD_END_CLOSERS = new Set([")", "]"]);

/** POSIX's close-escape-reopen spelling of an apostrophe inside a single-quoted string. */
const POSIX_ESCAPED_APOSTROPHE = "'\\''";
/** That spelling as a JSON string encodes it: the backslash doubled. */
const JSON_POSIX_ESCAPED_APOSTROPHE = "'\\\\''";

/**
 * Authority text with every escaped quote of the opening's kind replaced by
 * neutral characters (GH-1774): inside a URL opened by `'`, POSIX's escaped
 * apostrophe (`'\\''`, or `'\\\\''` in JSON); inside one opened by `'` or `"`,
 * a quote an odd run of backslashes escapes (`\\"`, cmd's caret form `\\^"`,
 * or either as JSON encodes it). Their backslashes
 * are then not read as a special scheme's path delimiter, nor their quotes
 * as the closer. Positions are kept, so every index read from the result
 * fits the original.
 */
function neutralizeEscapedQuotes(text: string, closer: string | undefined): string {
  if (closer === "'") {
    // POSIX's escaped apostrophe raw and as JSON encodes it (`'\\\\''`); a JSON-escaped quote in the password too.
    return neutralizeBackslashedQuotes(text.replaceAll(JSON_POSIX_ESCAPED_APOSTROPHE, "_____").replaceAll(POSIX_ESCAPED_APOSTROPHE, "____"));
  }
  if (closer === '"') return neutralizeBackslashedQuotes(text);
  return text;
}

/** Index just past the run of backslashes that starts at `start`. */
function backslashRunEnd(text: string, start: number): number {
  let end = start;
  while (text[end] === "\\") end += 1;
  return end;
}

/**
 * Where the quote stands that the backslash run `[start, runEnd)` escapes,
 * or -1: an odd run before `"` (`\\"`), or before cmd's caret and `"`
 * (`\\^"`), or, as JSON encodes that caret form, any run, the caret and an
 * odd run before `"` (`\\\\^\\"`).
 */
function escapedQuoteEnd(text: string, start: number, runEnd: number): number {
  const odd = (runEnd - start) % 2 === 1;
  if (text[runEnd] === '"') return odd ? runEnd : -1;
  if (text[runEnd] !== "^") return -1;
  if (text[runEnd + 1] === '"') return odd ? runEnd + 1 : -1;
  const innerEnd = backslashRunEnd(text, runEnd + 1);
  return text[innerEnd] === '"' && (innerEnd - runEnd - 1) % 2 === 1 ? innerEnd : -1;
}

/**
 * Replace each quote that an odd run of backslashes escapes, optionally
 * across cmd.exe's caret (`\\"`, `\\^"`) or that caret form's JSON
 * encoding, and that run with neutral characters. One linear pass: each backslash run is read once, so a long
 * run with no quote after it costs no backtracking.
 */
function neutralizeBackslashedQuotes(text: string): string {
  const parts: string[] = [];
  let copied = 0;
  for (let index = text.indexOf("\\"); index >= 0; index = text.indexOf("\\", index)) {
    const runEnd = backslashRunEnd(text, index);
    const quote = escapedQuoteEnd(text, index, runEnd);
    if (quote >= 0) {
      parts.push(text.slice(copied, index), "_".repeat(quote + 1 - index));
      copied = quote + 1;
    }
    // Resume after a matched quote, so an inner run of the JSON caret form is never read twice.
    index = quote >= 0 ? quote + 1 : runEnd;
  }
  return copied === 0 ? text : `${parts.join("")}${text.slice(copied)}`;
}

/**
 * Where the delimiter that closes a URL stands in text, or -1. A quote,
 * backtick or angle bracket closes it wherever it stands; a parenthesis or
 * square bracket only at the end of the text, followed by nothing but
 * punctuation or Markdown emphasis (`(https://example.invalid).`,
 * `**[docs](https://example.invalid)**`), so a password that holds one
 * (`(https://ci:pa)ss words@host)`) is still read.
 */
function closingDelimiterAt(text: string, closer: string | undefined): number {
  if (closer === undefined) return -1;
  if (!WORD_END_CLOSERS.has(closer)) return unescapedIndexOf(text, closer);
  let end = text.length;
  while (end > 0 && /[.,;:!?*_~`]/u.test(text[end - 1]!)) end -= 1;
  return end > 0 && text[end - 1] === closer ? end - 1 : -1;
}

/**
 * Where the first occurrence of `character` stands that no escape covers
 * (`pa\\"ss` holds none), or -1. A backslash escapes a quote, and a doubled
 * apostrophe (`''`, PowerShell) is an apostrophe inside the string, never its
 * closing quote (GH-1774). Callers pass text whose POSIX and cmd escapes
 * {@link neutralizeEscapedQuotes} already neutralized.
 */
function unescapedIndexOf(text: string, character: string): number {
  for (let index = text.indexOf(character); index >= 0; index = text.indexOf(character, index + 1)) {
    if (character === "'" && text[index + 1] === "'") {
      index += 1;
      continue;
    }
    let backslashes = 0;
    while (index - backslashes > 0 && text[index - backslashes - 1] === "\\") backslashes += 1;
    if (backslashes % 2 === 0) return index;
  }
  return -1;
}

/**
 * The scheme separator a word opens its URL at: the last `:` that an authority
 * slash or backslash follows and whose scheme starts the word or follows a
 * query, fragment or opening character (`…?next=https://u:p`, `{"url":"https://…`),
 * so a URL nested in another one's query is judged; otherwise the first such
 * `:`, so a `:/` inside userinfo (`ssh://ci:pa:/ss`) is that userinfo's text.
 * Returns -1 when the word has none.
 */
function lastSchemeSeparator(word: string): number {
  let first = -1;
  for (let index = word.length - 2; index >= 0; index -= 1) {
    if (word[index] !== ":" || (word[index + 1] !== "/" && word[index + 1] !== "\\")) continue;
    const start = schemeStartBefore(word, index);
    if (start === 0 || /[=?&#"'`(<[{,]/u.test(word[start - 1]!)) return index;
    first = index;
  }
  return first;
}

/** Where the scheme that ends at `colon` starts, read back over scheme characters. */
function schemeStartBefore(word: string, colon: number): number {
  let start = colon;
  while (start > 0 && /[A-Za-z0-9+.-]/u.test(word[start - 1]!)) start -= 1;
  return start;
}

/**
 * How a non-empty authority head opens a whitespace-bearing userinfo. A
 * `host:port` head is public only when a space follows the word: after a tab
 * or line break, which URL parsers drop, it may be a dotted username and a
 * digit-led password (`https://jane.doe:1234` then a tab then `…@host`).
 */
function authorityOpening(head: string, droppedBlankAfter: boolean): "user" | "label" | undefined {
  if (head.includes(":")) return !droppedBlankAfter && head.length <= HOST_PORT_MAX_LENGTH && HOST_PORT.test(head) ? undefined : "user";
  return AT_OR_ENCODED_AT.test(head) ? undefined : "label";
}

/**
 * Where a whitespace-bearing userinfo opened by the word ending at `from`
 * ends: after the later word that holds its last `@` or `%40` separator, or
 * -1 when none does. The search reads words across any whitespace (URL
 * parsers drop tabs and line breaks), takes the last separator that starts
 * within the word and length bounds, as a parser takes the authority's last
 * `@`, and stops at a word that starts another URL or holds a path delimiter,
 * or the opening's closing delimiter, before any separator, which ends the
 * authority. A `label` opening also needs a password colon before its
 * separator: a `:` with text after it in the same word, or one that a tab or
 * line break follows, and never a clock time (`09:30`); a `:` that a space
 * follows counts only when the separator's host goes on into a path
 * (`account: secret@host/x`, never `support: ops@example.org`). The word that holds the
 * separator may run past the length bound (a long query), and each opening
 * reads at most that word and the bounded span before it.
 */
function spacedUserinfoEnd(text: string, from: number, opening: SpacedOpening, seed = -1): number {
  const limit = Math.min(text.length, from + SPACED_USERINFO_MAX_LENGTH);
  let index = from;
  let end = seed;
  let colonSeen = opening.kind === "user";
  // A colon that a space follows (`account: secret`) is weaker evidence, because prose writes `support: me@x`.
  let spacedColonSeen = false;
  for (let words = 0; words < SPACED_USERINFO_MAX_WORDS && index < limit; words += 1) {
    const bounds = nextWord(text, index, limit);
    if (bounds === undefined) break;
    // Three code units past the bound complete a `%40` or `%^40` that starts inside it.
    const read = readAuthorityWord(text.slice(bounds[0], Math.min(bounds[1], limit + 3)), limit - bounds[0], opening);
    if (read.startsUrl) break;
    if (endsUserinfo(read, colonSeen, spacedColonSeen)) end = bounds[1];
    const dropped = /[\t\r\n]/u.test(text[bounds[1]] ?? "");
    colonSeen ||= read.colon || (read.trailingColon && dropped);
    spacedColonSeen ||= read.trailingColon;
    if (read.endsAuthority) break;
    index = bounds[1];
  }
  return end;
}

/**
 * Whether a later word's separator ends the userinfo: a password colon came
 * before it, or a colon that a space follows did and the separator's host goes
 * on into a path, as a URL's does and an email's never does, or the delimiter
 * that opened the URL closes it there.
 */
function endsUserinfo(read: ReturnType<typeof readAuthorityWord>, colonSeen: boolean, spacedColonSeen: boolean): boolean {
  if (!read.separator) return false;
  return colonSeen || read.colonBeforeSeparator || (spacedColonSeen && (read.hasPath || read.closedByOpener));
}

/** The next word that starts at or after `index` and before `limit`, as its start and end, or undefined. */
function nextWord(text: string, index: number, limit: number): readonly [start: number, end: number] | undefined {
  let start = index;
  while (start < limit && /\s/u.test(text[start]!)) start += 1;
  if (start === limit) return undefined;
  let end = start;
  while (end < text.length && !/\s/u.test(text[end]!)) end += 1;
  return [start, end];
}

/**
 * Whether text holds a `:` that can separate a username from its password:
 * the first `:` has text after it and the text is no clock time (`09:30`), so
 * prose such as `support: ops@example.org` or `at 09:30` never holds one, while
 * a numeric username part (`123:pass`) does.
 */
function hasPasswordColon(text: string): boolean {
  const colon = text.indexOf(":");
  return colon >= 0 && colon < text.length - 1 && !CLOCK_TIME.test(text);
}

/** A clock time written as one word (`09:30`, `12:30Z`, `9:30pm,`), never a username and password. */
const CLOCK_TIME = /^\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[AaPp][Mm])?[.,;:!?)]*$/;

/**
 * How one later word reads inside an authority, up to its first path delimiter
 * or the opening's closing delimiter, either of which ends the authority. Its
 * separator is the last `@` or `%40` that starts before `maxStart`. The word
 * starts another URL when the text before its first path delimiter ends with
 * a scheme and its `:` (`https://…`), read back from that `:` so a long word
 * costs one pass.
 */
function readAuthorityWord(rawWord: string, maxStart: number, opening: SpacedOpening): {
  startsUrl: boolean;
  separator: boolean;
  colonBeforeSeparator: boolean;
  colon: boolean;
  trailingColon: boolean;
  hasPath: boolean;
  closedByOpener: boolean;
  endsAuthority: boolean;
} {
  const word = neutralizeEscapedQuotes(rawWord, opening.closer);
  // Only a special scheme's authority ends at a path, query or fragment delimiter; OpenSSH reads
  // `ssh://a/b@host` as user `a/b`.
  const delimiter = opening.special ? word.search(/[/\\?#]/u) : -1;
  const beforePath = delimiter < 0 ? word : word.slice(0, delimiter);
  const closed = closingDelimiterAt(beforePath, opening.closer);
  const scheme = word.search(/:[/\\]/u);
  const authority = closed < 0 ? beforePath : beforePath.slice(0, closed);
  const last = Math.min(authority.length, maxStart) - 1;
  const separator = last < 0 ? -1 : Math.max(authority.lastIndexOf("@", last), lastEncodedAtIndex(authority, last));
  return {
    startsUrl: scheme >= 0 && closed < 0 && startsWithScheme(word.slice(0, scheme + 1)),
    separator: separator >= 0,
    // A colon right before the separator is an empty password (`deploy-token:@host`).
    colonBeforeSeparator: separator > 0 && (hasPasswordColon(authority.slice(0, separator)) || authority[separator - 1] === ":"),
    colon: hasPasswordColon(authority),
    trailingColon: authority.endsWith(":"),
    // Whether the separator's host goes on into a path, judged apart from whether a slash ends the search.
    hasPath: closed < 0 && separator >= 0 && /[/\\]/u.test(word.slice(separator + 1)),
    closedByOpener: closed >= 0,
    endsAuthority: delimiter >= 0 || closed >= 0,
  };
}

/**
 * Whether text, which ends with a `:`, is a URL scheme and that `:`, optionally after one opening
 * quote, backtick, parenthesis or bracket: the start of another URL
 * (`https://…`, `(https://…`). A scheme inside a query (`…?next=https://…`)
 * is part of the current URL, not a new one. Read back from the end, so a
 * long word costs one pass.
 */
function startsWithScheme(text: string): boolean {
  // The caller passes the text up to and including a scheme separator's `:`.
  const start = schemeStartBefore(text, text.length - 1);
  // A one-letter scheme is a Windows drive (`C:/Temp`), never another URL.
  return start < text.length - 2 && /[A-Za-z]/u.test(text[start]!) && (start === 0 || (start === 1 && /["'`(<[]/u.test(text[0]!)));
}

/**
 * The opening a word makes for a whitespace-bearing userinfo, where its scan
 * starts, and the end its own words already reach, or undefined. A `pending`
 * word's authority starts in the next word, judged as if the blank between them
 * were dropped; a special scheme's authority there ends at its path, which the
 * opening judges apart (`https://` then a tab then `token:x@host/repo`). When
 * that word holds the separator, the join reaches at least its end, and when
 * the word goes on into a path the authority has ended there (`final`).
 */
function openingAt(text: string, word: string, from: number): { opening: SpacedOpening; from: number; seed: number; final: boolean } | undefined {
  const opening = spacedUserinfoOpening(word, /[\t\r\n]/u.test(text.charAt(from)));
  if (opening?.kind !== "pending") return opening === undefined ? undefined : { opening, from, seed: -1, final: false };
  const next = nextWord(text, from, Math.min(text.length, from + SPACED_USERINFO_MAX_LENGTH));
  if (next === undefined) return undefined;
  const nextText = neutralizeEscapedQuotes(text.slice(next[0], next[1]), opening.closer);
  // The rest of the authority slashes may follow the blank too (`https:/` tab `/u:pass`).
  const slashes = /^[/\\]*/.exec(nextText)![0];
  const body = nextText.slice(slashes.length);
  const pathless = opening.special ? body.split(/[/\\?#]/u, 1)[0]! : body;
  // The delimiter that opened a quoted URL closes its authority too (`"https://` tab `token:x@host"`).
  const closed = closingDelimiterAt(pathless, opening.closer);
  const authorityWord = `${slashes}${closed < 0 ? pathless : pathless.slice(0, closed)}`;
  const holdsSeparator = AT_OR_ENCODED_AT.test(authorityWord);
  // A separator after a dropped blank is userinfo whatever its head holds (`https://` tab `token@host`).
  const joined = holdsSeparator ? { ...opening, kind: "user" as const } : spacedUserinfoOpening(`${word}${authorityWord}`);
  if (joined === undefined || joined.kind === "pending") return undefined;
  const seed = holdsSeparator ? next[1] : -1;
  // A path, query, fragment or closing delimiter in that word already ended the authority, so later prose is never searched.
  return { opening: joined, from: next[1], seed, final: authorityWord.length < nextText.length };
}

/**
 * Join each URL whose userinfo holds blanks into one word before the word
 * rule runs, so `https://user:pass words%40host/path` loses its whole userinfo
 * instead of being judged as harmless-looking words (GH-1773). The joined span
 * is redacted by {@link redactUrlCredentialsInToken}, so the blanks inside it
 * fall in the removed span, exactly as for a single argv token.
 */
function redactSpacedUserinfo(text: string): string {
  let result = "";
  let cursor = 0;
  for (const [start, end] of spacedUserinfoSegments(text)) {
    result += `${text.slice(cursor, start)}${redactUrlCredentialsInToken(text.slice(start, end))}`;
    cursor = end;
  }
  return cursor === 0 ? text : `${result}${text.slice(cursor)}`;
}

/** {@link redactSpacedUserinfo} with its runs. */
function readSpacedUserinfo(text: string): Reading {
  const builder = new ReadingBuilder();
  let cursor = 0;
  for (const [start, end] of spacedUserinfoSegments(text)) {
    builder.keep(text, cursor, start);
    builder.add(readToken(text.slice(start, end)), start);
    cursor = end;
  }
  builder.keep(text, cursor, text.length);
  return builder.build(text);
}

/**
 * Each joined URL span whose userinfo holds blanks, from the word that opens
 * it to its end, in order. The spans are yielded as they are found, so a text
 * of many joins holds no list of them (CodeRabbit on PR #1848).
 */
function* spacedUserinfoSegments(text: string): Generator<[number, number]> {
  if (!/:[/\\]/u.test(text)) return;
  const word = new RegExp(WORD_RUN);
  for (let match = word.exec(text); match !== null; match = word.exec(text)) {
    const opened = openingAt(text, match[0], match.index + match[0].length);
    if (opened === undefined) continue;
    const end = opened.final ? opened.seed : spacedUserinfoEnd(text, opened.from, opened.opening, opened.seed);
    if (end === -1) continue;
    word.lastIndex = end;
    yield [match.index, end];
  }
}

/** Whether a word starts a URL: its text up to its first scheme separator is a scheme, optionally after one opening quote or bracket. */
function wordStartsUrl(word: string): boolean {
  const colon = word.search(/:[/\\]/u);
  return colon >= 0 && startsWithScheme(word.slice(0, colon + 1));
}

/**
 * Apply {@link redactUrlCredentialsInToken} to every whitespace-delimited word
 * of free text, after removing the running invocation's registered fragments
 * and joining each URL userinfo that holds blanks into one word.
 */
export function redactUrlCredentialsInText(text: string): string {
  return oneRedaction(redactText, text);
}

/** {@link redactUrlCredentialsInText} inside its redaction. */
function redactText(text: string): string {
  const invocation = invocations.getStore() ?? NO_INVOCATION;
  // An invocation that registered no fragment and no short spelling removes nothing, so its rounds settle the
  // URL rule alone, as an uncarried text does; read that way, it takes the uncarried shortcuts past a second
  // admission (Codex review round 50 on PR #1848: a 48 MiB document was rebuilt through it).
  if (!invocation.carried || registersNothing(invocation)) return redactUrlUserinfoInText(text);
  // One URL pass runs first, while every separator is still in place: a registered fragment can span a
  // separator (a password holding `%40` before an `a`-initial host) and would hide the userinfo end. It is
  // one pass, as 2026.12.11 ran it: settled first, a second join could take text that removing a fragment
  // would have kept apart (Codex review round 22 on PR #1848). Fragment removal then scrubs split echoes,
  // and the URL rule settles what that removal exposed. A placeholder either step inserts can complete a
  // match for the other, so the two repeat while the text changes, at most SETTLE_ROUNDS times, so a call
  // stays linear in the text. Only a secret that spells part of the placeholder chains past that bound, and
  // then a later call removes more, never less.
  let current = documentStep(text);
  let admitted = current.admitted;
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    const removed = removeRegisteredFragments(current.text, invocation);
    const next = documentPass(removed);
    admitted ||= next.admitted;
    if (next.text === current.text) {
      // Where the first round removed nothing and changed nothing, the first pass is the whole result. As for an
      // uncarried text, the admission below would choose it: in that pass each document's reading keeps every
      // unit its word reading keeps, and the word reading's later passes and removals only remove more (Codex
      // review round 51 on PR #1848: a fragment absent from a 48 MiB document still rebuilt both readings).
      if (round === 0 && removed === current.text) return current.text;
      break;
    }
    current = next;
  }
  if (!admitted) return current.text;
  // A document reading admitted before fragment removal can change where a later join ends, so the whole
  // process is admitted against the word reading's (Codex review round 20 on PR #1848).
  return admitWhole(text, (readDocuments, joined) => carriedReading(text, invocation, readDocuments, joined));
}

/** One pass of the URL userinfo rules with spaced documents read, and whether any document took another reading. */
function documentStep(text: string): { text: string; admitted: boolean } {
  return !AT_OR_ENCODED_AT.test(text) && !text.includes(JSON_UNICODE_ESCAPE) ? { text, admitted: false } : redactWords(redactSpacedUserinfo(text));
}

/**
 * The URL userinfo rules with spaced documents read, as text, whether any
 * document took another reading, and how many passes changed the text where
 * documents were read (0 where none was).
 */
function documentPass(text: string): SettledText {
  // The sign the token rule itself asks for, so every word it would read reaches it: a word that is a
  // document can spell its separator through escapes, at any depth.
  if (!AT_OR_ENCODED_AT.test(text) && !text.includes(JSON_UNICODE_ESCAPE)) return { text, admitted: false, changedPasses: 0 };
  // A spaced document needs a blank and a brace or bracket in the text itself: passes never add a blank or
  // a brace, and a placeholder's bracket never opens a JSON value. A text without one is read word by word.
  const spans = spacedDocumentSpans(text);
  if (spans.length === 0) return { text: settleWords(text), admitted: false, changedPasses: 0 };
  return settleDocuments(text, spans);
}

/**
 * A settled text, whether any document took another reading, how many passes
 * changed the text, and what the first of those passes gave.
 */
interface SettledText {
  readonly text: string;
  readonly admitted: boolean;
  readonly changedPasses: number;
  readonly first?: string;
}

/**
 * The text as read with spaced documents read another way, where that whole
 * reading keeps every unit the word reading alone keeps, else as the word
 * reading gives it.
 */
function admitWhole(text: string, readingOf: (readDocuments: boolean, joined: Reading) => Reading): string {
  // Both readings start with the same spaced-userinfo join, which is read once. They are then taken one at a
  // time, each reduced to its text and kept units, so the two are never held whole together (Codex review on
  // PR #1848).
  const joined = readSpacedUserinfo(text);
  const plain = keptReading(readingOf(false, joined), text.length);
  const read = keptReading(readingOf(true, joined), text.length);
  return keepsAll(read.kept, plain.kept) ? read.text : plain.text;
}

/** A reading's text and which of the read text's `length` units it keeps. */
function keptReading(reading: Reading, length: number): { text: string; kept: KeptStretches } {
  return { text: reading.text, kept: keptUnits(reading, length) };
}

/** {@link redactUrlCredentialsInText}'s rounds for one invocation, spaced documents read or not, traced back to the text. */
function carriedReading(text: string, invocation: InvocationCredentials, readDocuments: boolean, joined: Reading): Reading {
  let current = readStep(text, readDocuments, joined);
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    const fragments = readRegisteredFragments(current.text, invocation);
    const next = composeReadings(current, composeReadings(fragments, settleReading(fragments.text, readDocuments)));
    if (next.text === current.text) break;
    current = next;
  }
  return current;
}


/**
 * Apply the token rule to each word of free text, one run of non-blanks at a
 * time, as 2026.12.11 did. When `readDocuments` is set, a JSON object or
 * array that holds a blank and stands as a word of its own (or after an
 * inline option's `=`) may instead be read another way
 * ({@link chooseSpacedReading}), but only where that reading keeps every unit
 * the word reading keeps. Split at blanks alone, a word ran across members
 * and was read as one conservative token, which took public members beside a
 * kept drive path such as `C:/Program Files/@x`; every reading of such a
 * document tried alone removed some public text 2026.12.11 kept (Codex review
 * rounds 13 to 18 on PR #1848).
 */
function readWords(text: string, readDocuments: boolean, known: readonly string[] = []): Reading {
  const builder = new ReadingBuilder();
  let cursor = 0;
  for (const [begin, end] of readDocuments ? spacedDocumentSpans(text) : []) {
    addPlainWords(builder, text, cursor, begin);
    builder.add(chooseSpacedReading(text.slice(begin, end)).reading, begin);
    cursor = end;
  }
  addPlainWords(builder, text, cursor, text.length);
  return builder.build(text, known);
}

/** {@link readWords} with documents read, as text only, and whether any document took a reading other than the word reading. */
function redactWords(text: string, spans = spacedDocumentSpans(text)): { text: string; admitted: boolean } {
  let redacted = "";
  let admitted = false;
  let changed = false;
  let cursor = 0;
  for (const [begin, end] of spans) {
    const before = text.slice(cursor, begin);
    const words = redactPlainWords(before);
    const document = text.slice(begin, end);
    const chosen = chooseSpacedReading(document);
    changed ||= words !== before || chosen.reading.text !== document;
    redacted += words + chosen.reading.text;
    admitted ||= chosen.admitted;
    cursor = end;
  }
  const after = text.slice(cursor);
  const words = redactPlainWords(after);
  // A pass that changed nothing gives the text itself: a joined copy equal to it was flattened to be compared,
  // a copy of a 48 MiB text for each settled pass (Codex review round 48 on PR #1848).
  return { text: changed || words !== after ? redacted + words : text, admitted };
}

/** The spaced JSON documents of a text that {@link readWords} may read another way. */
function spacedDocumentSpans(text: string): Array<[number, number]> {
  return /\s/u.test(text) && /[[{]/u.test(text) ? jsonDocumentSpans(text, spacedWordDocumentTest(text)) : [];
}

/**
 * The token rule over each run of non-blanks. Only a changed word and the
 * stretch before it are collected, so a pass that changes nothing holds no
 * part of its own: a replacement callback held every word and its result to
 * the end of each pass, and the settle loop's repeated passes over a long
 * stretch of words pushed the peak to twice the releases' (Codex review on
 * PR #1848).
 */
function redactPlainWords(text: string): string {
  const parts = new TextParts();
  let cursor = 0;
  for (const match of text.matchAll(WORD_RUN)) {
    const redacted = redactUrlCredentialsInToken(match[0]);
    if (redacted === match[0]) continue;
    parts.push(text.slice(cursor, match.index));
    parts.push(redacted);
    cursor = match.index + match[0].length;
  }
  if (parts.empty) return text;
  parts.push(text.slice(cursor));
  return parts.join();
}

/**
 * One spaced JSON document. 2026.12.11 read a document word by word when a
 * blank was left in it, and string by string when its URL rule had removed
 * the blank with a spaced drive path, which GH-1847 now keeps. Of three
 * readings, each free of reveals in the seeded differential on its own (the
 * whole document as one token, which reads each string whole; each string's
 * words after their JSON lead; each string's words as nested strings), the
 * one that keeps most is used among those that keep every unit the word
 * reading keeps; where none does, or none keeps more, the word reading is
 * used byte for byte.
 */
function chooseSpacedReading(document: string): { reading: Reading; admitted: boolean } {
  // Every reading asks whether the document is JSON, so its verdict is kept until the last one is done.
  return whileReading(document, () => chooseReadingOf(document));
}

/** {@link chooseSpacedReading}'s choice. */
function chooseReadingOf(document: string): { reading: Reading; admitted: boolean } {
  // A word reading that keeps the whole document leaves no unit for another reading to keep more of, so
  // the other readings are never built for it, and a word reading that changed nothing carries no runs
  // (Codex review on PR #1848 measured 120 MiB and 0.4 s for an unchanged 1 MiB document without this). The
  // word reading is taken once, traced: an untraced pass before it read every changed word twice.
  const words = readPlainWords(document);
  if (words.runs === undefined) return { reading: words, admitted: false };
  const wordsKept = keptUnits(words, document.length);
  let best: Reading | (() => Reading) = words;
  let bestCount = countKept(wordsKept);
  // Each reading is judged only once the last is, so a rejected one is never held beside the next (Codex
  // review on PR #1848: three dense readings held together peaked at three times the release). The token
  // reading is built to be judged; a string reading is judged by the units it keeps, and built only if chosen.
  // A reading that changed nothing keeps every unit, which no other reading can better, so it carries no
  // mask (Codex review on PR #1848: two more document-sized masks were built after an unchanged token reading).
  const judges: Array<() => { kept: KeptStretches | undefined; reading: Reading | (() => Reading) } | undefined> = [
    () => {
      const reading = readTokenKeeping(document, wordsKept);
      return reading && { kept: reading.runs === undefined ? undefined : keptUnits(reading, document.length), reading };
    },
    ...[readLedOrPlainWord, readNestedWord].map((readWord) => () => ({
      kept: documentStringsKept(document, readWord),
      reading: () => readDocumentStrings(document, readWord),
    })),
  ];
  for (const judge of judges) {
    const judged = judge();
    if (judged === undefined) continue;
    const { kept, reading } = judged;
    const count = kept === undefined ? document.length : countKept(kept);
    if (count > bestCount && (kept === undefined || keepsAll(kept, wordsKept))) {
      best = reading;
      bestCount = count;
    }
    if (bestCount === document.length) break;
  }
  const chosen = typeof best === "function" ? best() : best;
  return { reading: chosen, admitted: chosen !== words };
}

/**
 * A reading's stretches of units, flat: each stretch is its `length` and its
 * `source`, so a stretch of `length` units is the read text's units from
 * `source` on, or placeholder units, which stand for none, where `source` is
 * -1. Two numbers in one array cost a sixteenth of a pair array per stretch,
 * so a reading of hundreds of thousands of changed words stays near the
 * releases' cost for the same text (Codex review on PR #1848).
 */
type Runs = number[];

/**
 * What a reader makes of a text: the text it gives, and its units as runs
 * traced back to the read text. A reading that changed nothing carries no
 * runs: each unit is its own. Runs keep the cost proportional to what a
 * reading changed, not to the text's length: one origin per unit took about
 * 1.4 GiB for an 8 MiB text (CodeRabbit on PR #1848).
 */
interface Reading {
  readonly text: string;
  readonly runs?: Readonly<Runs>;
}

/** A reading's runs, its whole text one run of its own units where it changed nothing (an empty run adds none). */
function runsOf(reading: Reading): Readonly<Runs> {
  return reading.runs ?? [reading.text.length, 0];
}

/** Append a run, joined to the last one where it continues it. */
function appendRun(runs: Runs, length: number, source: number): void {
  if (length === 0) return;
  const last = runs.length - 2;
  if (last >= 0 && (source < 0 ? runs[last + 1]! < 0 : runs[last + 1]! >= 0 && runs[last + 1]! + runs[last]! === source)) {
    runs[last] += length;
  } else {
    runs.push(length, source < 0 ? -1 : source);
  }
}

/**
 * Collects a text part by part, in order. Every 1,024 short parts are joined
 * into one flat string as they come, and those strings once at the end, so a
 * text of hundreds of thousands of short parts never holds them all: held to
 * the end, the parts outlived the young generation and doubled a dense
 * reading's peak (Codex review on PR #1848). A long part is kept as it is,
 * never joined into such a string: a 64 MiB stretch among a thousand short
 * parts was copied once by that join and again at the end, even where the
 * text then proved unchanged (Codex review round 51 on PR #1848).
 */
/** The length from which a {@link TextParts} part is kept as it is. */
const UNFOLDED_PART_UNITS = 4_096;

class TextParts {
  private readonly joined: string[] = [];
  private parts: string[] = [];
  private units = 0;

  /** Append a part. */
  push(part: string): void {
    this.units += part.length;
    if (part.length >= UNFOLDED_PART_UNITS) {
      this.fold();
      this.joined.push(part);
      return;
    }
    this.parts.push(part);
    if (this.parts.length >= 1_024) this.fold();
  }

  /** Join the short parts collected since the last long one into one string. */
  private fold(): void {
    if (this.parts.length === 0) return;
    this.joined.push(this.parts.join(""));
    this.parts = [];
  }

  /** Whether no part was appended. */
  get empty(): boolean {
    return this.joined.length === 0 && this.parts.length === 0;
  }

  /**
   * The text collected so far, as one flat string: a long joined part with
   * short parts after it made a cons string, which the next search over the
   * text copied whole again (Codex review round 51 on PR #1848).
   */
  join(): string {
    this.fold();
    return this.joined.join("");
  }

  /** Whether the text collected so far is `target`, compared part by part without joining it. */
  spells(target: string): boolean {
    if (this.units !== target.length) return false;
    let offset = 0;
    for (const part of [this.joined, this.parts].flat()) {
      if (!target.startsWith(part, offset)) return false;
      offset += part.length;
    }
    return true;
  }
}

/** Collects a reading's text and runs, part by part, in order. */
class ReadingBuilder {
  private readonly parts = new TextParts();
  private readonly runs: Runs = [];

  /** Keep the units `from` to `to` of the read text as written. */
  keep(source: string, from: number, to: number): void {
    if (to === from) return;
    this.parts.push(source.slice(from, to));
    appendRun(this.runs, to - from, from);
  }

  /** Append a reading of the read text's units from `offset` on. */
  add(reading: Reading, offset: number): void {
    this.parts.push(reading.text);
    const runs = runsOf(reading);
    for (let index = 0; index < runs.length; index += 2) {
      const source = runs[index + 1]!;
      appendRun(this.runs, runs[index]!, source < 0 ? -1 : source + offset);
    }
  }

  /** Append a placeholder, which stands for no unit of the read text. */
  placeholder(): void {
    this.parts.push(URL_CREDENTIAL_PLACEHOLDER);
    appendRun(this.runs, URL_CREDENTIAL_PLACEHOLDER.length, -1);
  }

  /**
   * The reading collected so far. Where it kept every unit of `source` in
   * place, it is `source` itself, unbuilt: a settle pass that changed nothing
   * copied a 48 MiB text again (Codex review round 48 on PR #1848). Where it
   * spells one of the `known` texts, it is that text.
   */
  build(source?: string, known: readonly string[] = []): Reading {
    const runs = this.runs;
    if (source !== undefined && runs.length === 2 && runs[1] === 0 && runs[0] === source.length) return { text: source };
    // A text the untraced passes already built is taken as it is, not joined again (Codex review round 48 on
    // PR #1848: the admission's two readings copied a 48 MiB text the settled passes held).
    return { text: known.find((text) => this.parts.spells(text)) ?? this.parts.join(), runs };
  }
}

/**
 * Which units of a read text a reading keeps as written: the stretches it
 * keeps, flat, each its start and end, in order and apart, so a stretch is
 * as long as it can be. Their cost follows what a reading changed, not the
 * text's length: one byte per unit took four document-sized masks for a
 * 64 MiB document of one credential (Codex review round 48 on PR #1848).
 */
type KeptStretches = number[];

/** Add the units `start` to `end` to kept stretches, after every stretch they hold or joined to the last. */
function keepStretch(kept: KeptStretches, start: number, end: number): void {
  if (end <= start) return;
  if (kept.length > 0 && kept[kept.length - 1]! >= start) kept[kept.length - 1] = Math.max(kept[kept.length - 1]!, end);
  else kept.push(start, end);
}

/** Which of a read text's `length` units a reading keeps as written. */
function keptUnits(reading: Reading, length: number): KeptStretches {
  const kept: KeptStretches = [];
  if (reading.runs === undefined) {
    keepStretch(kept, 0, length);
    return kept;
  }
  // A reading keeps the units it keeps in their order, so its runs list them from the first.
  const runs = reading.runs;
  for (let index = 0; index < runs.length; index += 2) {
    const source = runs[index + 1]!;
    if (source >= 0) keepStretch(kept, source, source + runs[index]!);
  }
  return kept;
}

/** How many units kept stretches keep. */
function countKept(kept: KeptStretches): number {
  let count = 0;
  for (let index = 0; index < kept.length; index += 2) count += kept[index + 1]! - kept[index]!;
  return count;
}

/** Whether the `wider` stretches keep every unit the `narrower` ones keep. */
function keepsAll(wider: KeptStretches, narrower: KeptStretches): boolean {
  // A stretch is as long as it can be, so a narrower one is kept only where one wider stretch holds it.
  let at = 0;
  for (let index = 0; index < narrower.length; index += 2) {
    while (at < wider.length && wider[at + 1]! <= narrower[index]!) at += 2;
    if (at >= wider.length || wider[at]! > narrower[index]! || wider[at + 1]! < narrower[index + 1]!) return false;
  }
  return true;
}

/** Whether a reading keeps each unit where it was: no runs, or one run from the start. */
function keepsInPlace(reading: Reading): boolean {
  return reading.runs === undefined || reading.runs.length === 0 || (reading.runs.length === 2 && reading.runs[1] === 0);
}

/** A reading of a reading's text, with each unit traced back to the text the first reading read. */
function composeReadings(first: Reading, second: Reading): Reading {
  // A first reading that keeps each unit where it was (no runs, or one run from the start) passes the second
  // through, and a second reading that changed nothing leaves the first: an unchanged join is one such run,
  // and composing through it copied every run of the reading after it (Codex review on PR #1848).
  if (keepsInPlace(first)) return second;
  if (second.runs === undefined) return first;
  // A reading that does not keep each unit in place carries runs.
  const firstRuns = first.runs!;
  // Where each of the first reading's runs starts in its text, for a binary search.
  const starts: number[] = [];
  let position = 0;
  for (let index = 0; index < firstRuns.length; index += 2) {
    starts.push(position);
    position += firstRuns[index]!;
  }
  const runs: Runs = [];
  let cursor = 0;
  const secondRuns = second.runs;
  for (let pair = 0; pair < secondRuns.length; pair += 2) {
    const length = secondRuns[pair]!;
    const source = secondRuns[pair + 1]!;
    if (source < 0) {
      appendRun(runs, length, -1);
      continue;
    }
    let at = source;
    let remaining = length;
    for (let index = runHolding(starts, source, cursor); remaining > 0; index += 1) {
      const runLength = firstRuns[2 * index]!;
      const runSource = firstRuns[2 * index + 1]!;
      const within = at - starts[index]!;
      const take = Math.min(remaining, runLength - within);
      appendRun(runs, take, runSource < 0 ? -1 : runSource + within);
      at += take;
      remaining -= take;
      cursor = index;
    }
  }
  return { text: second.text, runs };
}

/**
 * The index of the run whose start is the last at or before `source`, among
 * run starts that rise from 0. The search gallops forward from `from`, or
 * from the first run where the source lies before that run's start, so the
 * sources of a reading, which mostly rise, cost linear time in all (Codex
 * review on PR #1848: a fresh binary search per run made composition
 * n log n).
 */
function runHolding(starts: readonly number[], source: number, from: number): number {
  let low = starts[from]! <= source ? from : 0;
  let step = 1;
  while (low + step < starts.length && starts[low + step]! <= source) {
    low += step;
    step *= 2;
  }
  // Every start past `low + step - 1` lies after the source.
  let high = Math.min(low + step, starts.length) - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle]! <= source) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The token rule over one token ({@link redactUrlCredentialsInToken} gives the same text), with its runs. */
function readToken(token: string): Reading {
  return readWith(token, (current) => tokenSpanSequence(current), true);
}

/**
 * {@link readToken} where only a reading that keeps every unit of `keeps`
 * can be used: nothing where its first pass removes one of them, since each
 * later pass only removes more. Such a reading's text is never built: two
 * losing readings of a 48 MiB document were each joined only to be rejected
 * (Codex review round 50 on PR #1848).
 */
function readTokenKeeping(token: string, keeps: KeptStretches): Reading | undefined {
  return readWith(token, (current) => tokenSpanSequence(current), true, keeps);
}

/** One word read as a string of a JSON document is ({@link jsonLiteralSpans}), until it settles. */
function readNestedWord(word: string): Reading {
  return readWith(word, (current) => jsonLiteralSpans(current, 1, false));
}

/** A string's first word read after its JSON lead ({@link readLedWord}), any other word by the token rule. */
function readLedOrPlainWord(word: string, _offset: number, ledWord: string | undefined): Reading {
  return ledWord === undefined ? readToken(word) : readLedWord(ledWord, ledWord.length - word.length);
}

/** Replace the spans a reader finds until the text settles, tracking where each unit came from. */
function readWith(token: string, spansOf: (current: string) => Iterable<CredentialSpan>, carriesDocuments?: boolean): Reading;
function readWith(token: string, spansOf: (current: string) => Iterable<CredentialSpan>, carriesDocuments: boolean, keeps: KeptStretches): Reading | undefined;
function readWith(token: string, spansOf: (current: string) => Iterable<CredentialSpan>, carriesDocuments = false, keeps?: KeptStretches): Reading | undefined {
  let current: Reading = { text: token };
  for (let pass = 0; pass < REDACTION_PASSES; pass += 1) {
    // Each unit of the current text traces back to the token's unit, a placeholder's to none. The text keeps
    // its verdict while its spans are found and until its replacement carries it. Only the first pass reads
    // the token's own units, so only it is checked against `keeps`.
    const read = current.text;
    const next = whileReading(read, () => {
      const replaced = replaceSpansTraced(read, spansOf(read), true, pass === 0 ? keeps : undefined);
      if (carriesDocuments && replaced.lost !== true && replaced.text !== read) carryDocumentVerdict(read, replaced.text);
      return replaced;
    });
    if (next.lost === true) return undefined;
    if (next.text === read) break;
    current = composeReadings(current, next);
  }
  return current;
}

/** {@link redactPlainWords} with its runs. */
function readPlainWords(text: string): Reading {
  const builder = new ReadingBuilder();
  return addPlainWords(builder, text, 0, text.length) ? builder.build() : { text };
}

/**
 * Append {@link readPlainWords}'s reading of the units `from` to `to` of a
 * text to a builder that reads the whole text, and tell whether any word
 * changed. A caller that collects a longer reading appends to its own
 * builder, so the runs of a long stretch of changed words are not built
 * once and then copied (Codex review on PR #1848).
 */
function addPlainWords(builder: ReadingBuilder, text: string, from: number, to: number): boolean {
  let cursor = from;
  let changed = false;
  for (const match of text.slice(from, to).matchAll(WORD_RUN)) {
    const read = readToken(match[0]);
    // A word the rule left whole joins the kept stretch, so the builder grows only where a word changed.
    if (read.runs === undefined) continue;
    builder.keep(text, cursor, from + match.index);
    builder.add(read, from + match.index);
    cursor = from + match.index + match[0].length;
    changed = true;
  }
  builder.keep(text, cursor, to);
  return changed;
}

/**
 * Reads one word of a JSON string, given the word, its offset in the string
 * and, for a string's first word, the JSON text that leads to the string
 * with the word after it: one slice of the document, so a long first word is
 * never copied to put its lead before it (Codex review round 50 on PR #1848:
 * two 48 MiB copies of one word).
 */
type WordReader = (word: string, offset: number, ledWord: string | undefined) => Reading;

/**
 * Each string of a JSON document (keys included), split at its blanks, with
 * each written word read by `readWord`. The structure between the strings is
 * kept.
 */
function readDocumentStrings(document: string, readWord: WordReader): Reading {
  const builder = new ReadingBuilder();
  let cursor = 0;
  for (const [at, length, reading] of changedStringWords(document, readWord)) {
    builder.keep(document, cursor, at);
    builder.add(reading, at);
    cursor = at + length;
  }
  builder.keep(document, cursor, document.length);
  return builder.build();
}

/**
 * Which units {@link readDocumentStrings} keeps, found without building its
 * text: a reading that loses the comparison is never built, where building
 * each one held a dense document's text and runs beside the word reading's
 * (Codex review on PR #1848).
 */
function documentStringsKept(document: string, readWord: WordReader): KeptStretches {
  // The changed words come in order and apart, and a word's reading keeps only units of the word.
  const kept: KeptStretches = [];
  let cursor = 0;
  for (const [at, length, reading] of changedStringWords(document, readWord)) {
    keepStretch(kept, cursor, at);
    const runs = runsOf(reading);
    for (let index = 0; index < runs.length; index += 2) {
      const source = runs[index + 1]!;
      if (source >= 0) keepStretch(kept, at + source, at + source + runs[index]!);
    }
    cursor = at + length;
  }
  keepStretch(kept, cursor, document.length);
  return kept;
}

/** Each word of a JSON document's strings that `readWord` changes: where it starts, its length, and its reading. */
function* changedStringWords(document: string, readWord: WordReader): Generator<[at: number, length: number, reading: Reading]> {
  const marked = markWithin(document);
  let leadStart = 0;
  // The span parsed as a JSON object or array, so its literals are known.
  for (const [start, end] of jsonStringLiterals(document)!) {
    const leadFrom = leadStart;
    leadStart = end;
    // A string with no at sign, encoded at sign or unicode escape is left whole by every word reader (its lead
    // is JSON structure, which holds none), so it stays in the kept stretch and costs nothing of its own
    // (Codex review on PR #1848: a quarter million short members held 174 MiB).
    if (!marked(start, end)) continue;
    for (const match of document.slice(start, end).matchAll(WORD_RUN)) {
      const reading = readWord(match[0], match.index, match.index === 0 ? document.slice(leadFrom, start + match[0].length) : undefined);
      // A word read unchanged stays in the kept stretch, as readPlainWords keeps it (Codex review on PR #1848:
      // one mark made every word and blank of a long string a part of its own, and a first word read after
      // its lead carries one run from its start even where it is unchanged).
      if (reading.text === match[0] && keepsInPlace(reading)) continue;
      yield [start + match.index, match[0].length, reading];
    }
  }
}

/**
 * A string's first word read after the JSON text that leads to it (`":"`,
 * `{"`), as 2026.12.11's word reading read it, so a credential at a string's
 * start keeps the reading it had. That text is the document's and stays: a
 * replaced span that took only some of it leaves the word as the word alone
 * reads, and one that ran on into the word leaves the placeholder and what
 * follows the span.
 */
function readLedWord(ledWord: string, leadLength: number): Reading {
  const lead = ledWord.slice(0, leadLength);
  const word = ledWord.slice(leadLength);
  const read = readToken(ledWord);
  const fromWord = (start: number): Reading => ({ text: read.text.slice(start), runs: runsAfterLead(read, start, lead.length) });
  if (read.text.startsWith(lead)) return fromWord(lead.length);
  if (read.text.endsWith(word)) return readToken(word);
  return fromWord(read.text.indexOf(URL_CREDENTIAL_PLACEHOLDER));
}

/**
 * The runs of a reading's units from `start` on, traced to the word after a
 * lead of `leadLength` units: a unit of the lead stands for none.
 */
function runsAfterLead(reading: Reading, start: number, leadLength: number): Runs {
  const runs: Runs = [];
  let position = 0;
  const read = runsOf(reading);
  for (let index = 0; index < read.length; index += 2) {
    const length = read[index]!;
    const source = read[index + 1]!;
    const skip = Math.max(0, Math.min(length, start - position));
    position += length;
    let count = length - skip;
    let from = source < 0 ? -1 : source + skip;
    if (from >= 0 && from < leadLength) {
      const inLead = Math.min(count, leadLength - from);
      appendRun(runs, inLead, -1);
      count -= inLead;
      from += inLead;
    }
    appendRun(runs, count, from < 0 ? -1 : from - leadLength);
  }
  return runs;
}

/**
 * Which spans {@link readWords} reads as a document: a JSON object or array
 * that holds a blank, with a blank or the end of the text after it, and a
 * blank, the start of the text or an inline option's `=` before it.
 */
function spacedWordDocumentTest(text: string): SpanTest {
  const holdsBlank = occurrenceWithin(text, /\s/gu);
  const holdsMark = occurrenceWithin(text, DOCUMENT_MARKS);
  return {
    opens: (begin) => (text[begin] === "{" || text[begin] === "[") && opensWord(text, begin),
    closes: (begin, end) => /^\s?$/u.test(text.charAt(end)) && holdsBlank(begin, end) && holdsMark(begin, end),
  };
}

/**
 * What the token rule needs to find a span in a word ({@link tokenSpans}): a
 * literal or encoded at sign, or a backslash and `u`. A spaced document
 * without one is left whole by every reading, so it is not parsed: a mark
 * elsewhere in the text had a mark-free document of a million members
 * parsed (Codex review on PR #1848). A mark cannot hold a bracket, so one
 * that starts inside a bracketed span ends inside it.
 */
const DOCUMENT_MARKS = /@|%\^?40|\\u/gu;

/**
 * Whether a match of a global `pattern` starts in `[begin, end)` of the text,
 * for spans asked about in order of their end, as a bracket scan closes
 * them: one forward walk finds the latest match start before each end, so
 * each test takes constant time on average, where a count per unit held
 * four bytes for each unit of the text (CodeRabbit on PR #1848). A span that
 * ends before the last one asked about starts the walk again.
 */
function occurrenceWithin(text: string, pattern: RegExp): (begin: number, end: number) => boolean {
  const occurrences = new RegExp(pattern.source, pattern.flags);
  // The latest match start before `walked`, and the first at or after it: -1 for none, -2 while not looked for.
  let latest = -1;
  let upcoming = -2;
  let walked = 0;
  return (begin, end) => {
    if (end < walked) {
      latest = -1;
      upcoming = -2;
      walked = 0;
    }
    for (;;) {
      if (upcoming === -2) {
        occurrences.lastIndex = walked;
        upcoming = occurrences.exec(text)?.index ?? -1;
      }
      if (upcoming < 0 || upcoming >= end) break;
      latest = upcoming;
      walked = upcoming + 1;
      upcoming = -2;
    }
    walked = Math.max(walked, end);
    return latest >= begin;
  };
}

/** Whether a word starts at `begin`, or an inline option's `=` (`--gate-evidence=`) ends right before it. */
function opensWord(text: string, begin: number): boolean {
  // A printable ASCII unit other than `=` is no blank, and most brackets follow one, so they are refused
  // without a pattern match: a test per bracket was most of a bracket scan's cost (Codex review on PR #1848).
  const before = text.charCodeAt(begin - 1);
  if (before > 0x20 && before < 0x7f && before !== 0x3d) return false;
  if (/^\s?$/u.test(text.charAt(begin - 1))) return true;
  if (text[begin - 1] !== "=") return false;
  let start = begin - 1;
  while (start > 0 && /[\w-]/u.test(text.charAt(start - 1))) start -= 1;
  return /^\s?$/u.test(text.charAt(start - 1)) && INLINE_OPTION_PREFIX.test(text.slice(start, begin));
}

/**
 * Apply the URL userinfo rules (spaced userinfo, then each word's token rule)
 * to free text, until the text no longer changes. One pass can leave a
 * userinfo for the next: a join that ends inside a word holding a later
 * URL's opening consumes that opening, and a word redacted inside a joined
 * JSON document changes what the next join reads (GH-1847). Each pass only
 * removes text, so a further pass never reveals any. Most texts settle in
 * one or two passes, and {@link TEXT_REDACTION_PASSES} bounds the cost at a
 * fixed number of reads of the text.
 */
function redactUrlUserinfoInText(text: string): string {
  const settled = settledUnlessAdmitted(text);
  if (typeof settled === "string") return settled;
  // Each traced reading takes the texts the untraced passes built for it where it reaches them, so neither
  // copies a long text again (Codex review round 48 on PR #1848).
  return admitWhole(text, (readDocuments, joined) => settleReading(text, readDocuments, joined, readDocuments ? settled.documents : settled.words));
}

/** Texts the untraced passes built, which the traced readings reach: the document reading's and the word reading's. */
interface KnownTexts {
  readonly documents: readonly string[];
  readonly words: readonly string[];
}

/**
 * {@link redactUrlUserinfoInText}'s settled text, or, where a later pass read
 * what an earlier one changed and the whole process is admitted, the texts
 * its untraced passes built.
 */
function settledUnlessAdmitted(text: string): string | KnownTexts {
  // Where no document took another reading in any pass, the result is the word reading's.
  const settled = documentPass(text);
  if (!settled.admitted) return settled.text;
  // Where at most one pass changed the text, that pass is the whole reading. In it each document's reading
  // keeps every unit its word reading keeps, and the word reading's later passes only remove more, so the
  // admission below would choose this very text; its two traced readings cost several times one pass, so
  // they are built only where a later pass read what an earlier one changed (Codex review on PR #1848).
  if (settled.changedPasses <= 1) return settled.text;
  // The admission gives either the settled text or the word reading's settled text, so where the two are one
  // text its traced readings are not built: a later pass that read a document as words left it as the word
  // reading leaves it, and tracing a long stretch of changed words beside it cost two and a half times the
  // releases (Codex review on PR #1848).
  const words = settleWords(text);
  if (settled.text === words) return settled.text;
  // A reading admitted in one pass can change what a later pass reads, as a replaced span that took the
  // slash ending an authority lets the next spaced join read on (Codex review round 18 on PR #1848). So the
  // settled result is admitted as a whole, only where it keeps every unit the word reading alone keeps.
  return { documents: [settled.first!, settled.text], words: [words] };
}

/** The URL userinfo rules applied until the text settles, spaced documents read as {@link redactWords} reads them, and whether any took another reading. */
function settleDocuments(text: string, spans: Array<[number, number]>): SettledText {
  let current = text;
  let admitted = false;
  let changedPasses = 0;
  let first: string | undefined;
  for (let pass = 0; pass < TEXT_REDACTION_PASSES; pass += 1) {
    const joined = redactSpacedUserinfo(current);
    // The first pass reads the caller's text again where no join changed it, so it takes the spaced documents
    // the caller found there instead of parsing each again (Codex review on PR #1848: a million members
    // parsed twice peaked at 234 MiB against the releases' 93 MiB).
    const next = redactWords(joined, joined === text ? spans : spacedDocumentSpans(joined));
    admitted ||= next.admitted;
    if (next.text === current) break;
    current = next.text;
    changedPasses += 1;
    if (changedPasses === 1) first = current;
  }
  return { text: current, admitted, changedPasses, first };
}

/** The URL userinfo rules applied word by word until the text settles. */
function settleWords(text: string): string {
  let current = text;
  for (let pass = 0; pass < TEXT_REDACTION_PASSES; pass += 1) {
    const next = redactPlainWords(redactSpacedUserinfo(current));
    if (next === current) break;
    current = next;
  }
  return current;
}

/** The URL userinfo rules applied until the text settles, spaced documents read as {@link readWords} reads them when `readDocuments` is set, with each unit traced back to the text. */
function settleReading(text: string, readDocuments: boolean, joined?: Reading, known: readonly string[] = []): Reading {
  let current: Reading = { text };
  for (let pass = 0; pass < TEXT_REDACTION_PASSES; pass += 1) {
    // The first pass reads the text itself, whose join the caller may already hold.
    const step = readStep(current.text, readDocuments, pass === 0 ? joined : undefined, known);
    if (step.text === current.text) break;
    current = composeReadings(current, step);
  }
  return current;
}

/** One pass of the URL userinfo rules (spaced userinfo, then each word), with its runs. */
function readStep(text: string, readDocuments: boolean, joined = readSpacedUserinfo(text), known: readonly string[] = []): Reading {
  return composeReadings(joined, readWords(joined.text, readDocuments, known));
}

/** One fragment-removal pass of the current invocation, as {@link redactUrlCredentialsInText} runs it between URL passes. */
function removeCurrentFragments(text: string): string {
  return removeRegisteredFragments(text, invocations.getStore() ?? NO_INVOCATION);
}

/** The units that pass removes from a text, or nothing where it removes none. */
function currentFragmentCover(text: string): Uint8Array | undefined {
  return registeredFragmentCover(text, invocations.getStore() ?? NO_INVOCATION);
}

/** The units of the kept texts that no reading holds. */
function keptVerdictUnits(): number {
  return judged.reduce((units, known) => units + (known.readers === 0 ? known.text.length : 0), 0);
}

/** Test-only access to the position-keeping escape neutralization (GH-1774), the spaced-document reading choice, one fragment pass and the JSON span candidates. */
export const urlCredentialsTestOnly = {
  neutralizeEscapedQuotes,
  chooseSpacedReading,
  removeCurrentFragments,
  currentFragmentCover,
  reachableSpans,
  spacedWordDocumentTest,
  runHolding,
  decodeJsonLiteral,
  isJsonText,
  jsonSyntax,
  keptVerdictUnits,
  unreadVerdicts,
  keptUnits,
  keepsAll,
  specialSchemeColon: SPECIAL_SCHEME_COLON,
  wordRun: WORD_RUN,
  TextParts,
  authorityStarts,
  anyAuthorityEnd: ANY_AUTHORITY_END,
  authorityEndings: [...AUTHORITY_ENDS, ...SENTENCE_ENDS].map(({ ends }) => ends),
  documentStringsKept,
};
