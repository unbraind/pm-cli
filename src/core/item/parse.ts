/**
 * @module core/item/parse
 *
 * Defines item parsing, formatting, and lifecycle helpers for Parse.
 */
import { PmCliError } from "../shared/errors.js";
import { EXIT_CODE } from "../shared/constants.js";
import { isCliMutationInput, preserveLiteralMutationInput, transferLiteralMutationInput } from "./literal-mutation-input.js";

const STDIN_TOKEN = "-";
/** Token shape that may open a key inside a comma-separated key=value entry. */
const CSV_KEY_PATTERN = /^[A-Za-z0-9_.-]+$/u;
const CONTINUABLE_VALUE_KEYS = new Set([
  "actual_result",
  "body",
  "cmd",
  "command",
  "customer_impact",
  "description",
  "environment",
  "expected_result",
  "impact",
  "location",
  "message",
  "note",
  "outcome",
  "repro_steps",
  "resolution",
  "text",
  "title",
  "unblock_note",
  "value",
  "why_now",
]);

/** Classify plaintext as structured key/value input using an explicit accepted-key vocabulary. */
export function looksLikeStructuredKeyValueEntry(
  raw: string,
  keys: readonly string[],
): boolean {
  if (raw.startsWith("```") || raw.includes("\n")) {
    return true;
  }
  const keyPattern = keys
    .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  return new RegExp(`^(?:[-*+]\\s+)?(?:${keyPattern})\\s*[:=]`, "i").test(raw);
}

/**
 * Parse a tag list into sorted, unique, lowercase tags. Commas and semicolons both separate tags, because pm's compact
 * output joins them with a semicolon and a copied list must round-trip (GH-1882). A JSON array states each tag exactly.
 */
export function parseTags(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return [];
  }
  const source = coerceJsonTagArray(trimmed) ?? trimmed.split(/[,;]/u);
  const tags = source
    .map((tag) => tag.trim())
    .filter(Boolean)
    .map((tag) => tag.toLowerCase());
  return Array.from(new Set(tags)).sort((a, b) => a.localeCompare(b));
}

/**
 * Restate a comma-joined tag list for {@link parseTags} so that a semicolon stays part of its tag. Arrays and imported
 * metadata were never copied from compact output, so only commas separate them.
 */
export function commaSeparatedTagInput(raw: string): string {
  return !raw.includes(";") || coerceJsonTagArray(raw.trim()) !== null ? raw : JSON.stringify(raw.split(","));
}

/** Join repeated `--tags` values. Once one is a JSON array, the whole list is restated as JSON so its exact tags survive. */
export function joinTagFlagValues(values: readonly string[]): string {
  return values.some((value) => coerceJsonTagArray(value.trim()) !== null) ? JSON.stringify(values.flatMap(parseTags)) : values.join(",");
}

/**
 * Read the semicolons of a tag edit flag typed on a command line as commas; a JSON array keeps its exact tags. A leading
 * comma, which adds no tag, keeps text such as `[1;2]` from turning into a JSON array.
 */
export function normalizeTagFlagText(value: string): string {
  if (!value.includes(";") || coerceJsonTagArray(value.trim()) !== null) return value;
  return `${value.trimStart().startsWith("[") ? "," : ""}${value.replaceAll(";", ",")}`;
}

/** Merge repeated `--add-tags` / `--remove-tags` values into a single normalized tag list. Each entry can itself be a separated list or a JSON array, mirroring the format accepted by `--tags`. A semicolon stays part of its tag; the command line reads its text through {@link normalizeTagFlagText} first. Returns a deterministically sorted, deduped list. */
export function collectTagFlagValues(
  values: readonly string[] | undefined,
): string[] {
  if (!Array.isArray(values) || values.length === 0) {
    return [];
  }
  const collected: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") {
      continue;
    }
    for (const tag of parseTags(commaSeparatedTagInput(raw))) {
      collected.push(tag);
    }
  }
  return Array.from(new Set(collected)).sort((a, b) => a.localeCompare(b));
}

/** Normalize a base tag list to the canonical form pm stores: trimmed, lowercased, non-empty. Existing item-metadata tags are almost always already canonical (parseTags lowercases on write), but legacy or hand-edited `.toon` files can carry mixed-case entries — normalizing here keeps additive and subtractive mutations case-insensitive (so `--add-tags beta` dedupes against an existing `Beta`, and `--remove-tags alpha` removes an existing `Alpha`). */
function normalizeBaseTags(baseTags: readonly string[]): string[] {
  // Defensive: item-metadata parsed from corrupted/hand-edited `.toon` (or an
  // external SDK caller) could pass a non-array or non-string entries despite
  // the `string[]` type — guard the array and skip non-strings rather than
  // throwing on `.filter`/`.trim()`.
  if (!Array.isArray(baseTags)) {
    return [];
  }
  return baseTags
    .filter((tag): tag is string => typeof tag === "string")
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);
}

/** Split a stored `acceptance_criteria` value into its individual criteria. Criteria are stored as one string joined with `"; "` (repeated `--ac` values accumulate that way), so the semicolon is the criterion boundary and cannot appear inside one criterion; entries are trimmed and blanks dropped. Non-string/absent values yield an empty list. */
export function splitAcceptanceCriteria(value: unknown): string[] {
  if (typeof value !== "string") {
    return [];
  }
  return value
    .split(";")
    .map((criterion) => criterion.trim())
    .filter(Boolean);
}

/** Apply additive/subtractive acceptance-criteria mutations to a base criteria list. Used by `pm update --add-ac/--remove-ac` so individual semicolon-free criteria can be edited without replacing the whole `acceptance_criteria` value (tag-API parity; disjoint additions merge cleanly across branches). Additions append in argv order and dedupe on exact trimmed text; removals match exact trimmed text and report unmatched selectors so a typo never becomes a silent no-op. */
export function applyAcceptanceCriteriaMutations(
  baseCriteria: readonly string[],
  add: readonly string[] | undefined,
  remove: readonly string[] | undefined,
): { criteria: string[]; unmatchedRemovals: string[] } {
  const criteria = baseCriteria
    .map((criterion) => criterion.trim())
    .filter(Boolean);
  for (const raw of add ?? []) {
    const criterion = raw.trim();
    if (criterion.includes(";")) {
      throw new PmCliError(
        'Acceptance criteria added with --add-ac cannot contain ";" because semicolons delimit stored criteria',
        EXIT_CODE.USAGE,
        {
          code: "acceptance_criteria_semicolon_forbidden",
          required: "Pass one semicolon-free criterion per --add-ac value",
          why: "A semicolon inside one criterion would be re-read as multiple criteria",
          nextSteps: [
            "Split the text into repeated --add-ac values, or replace the semicolon with punctuation that is not the storage delimiter",
          ],
        },
      );
    }
    if (criterion.length > 0 && !criteria.includes(criterion)) {
      criteria.push(criterion);
    }
  }
  const unmatchedRemovals: string[] = [];
  let remaining = criteria;
  for (const raw of remove ?? []) {
    const criterion = raw.trim();
    if (criterion.length === 0) {
      continue;
    }
    if (!remaining.includes(criterion)) {
      unmatchedRemovals.push(criterion);
      continue;
    }
    remaining = remaining.filter((entry) => entry !== criterion);
  }
  return { criteria: remaining, unmatchedRemovals };
}

/** Apply an additive tag mutation to a base tag list. Used by `pm create` and `pm update` so `--add-tags` extends `--tags` (or the existing tags) without replacing them. Output is sorted + deduped lowercase, matching `parseTags`. */
export function mergeAdditiveTags(
  baseTags: readonly string[],
  add: readonly string[] | undefined,
): string[] {
  const normalizedBase = normalizeBaseTags(baseTags);
  if (!add || add.length === 0) {
    return Array.from(new Set(normalizedBase)).sort((a, b) =>
      a.localeCompare(b),
    );
  }
  const merged = new Set<string>(normalizedBase);
  for (const tag of collectTagFlagValues(add)) {
    merged.add(tag);
  }
  return Array.from(merged).sort((a, b) => a.localeCompare(b));
}

/** Apply a subtractive tag mutation to a base tag list. Used by `pm update` so `--remove-tags x,y` prunes those entries without rewriting the full set. Removal is case-insensitive: both the base list and the removal selectors are normalized to canonical lowercase before matching. */
export function applyTagRemovals(
  baseTags: readonly string[],
  remove: readonly string[] | undefined,
): string[] {
  const normalizedBase = Array.from(new Set(normalizeBaseTags(baseTags))).sort(
    (a, b) => a.localeCompare(b),
  );
  if (!remove || remove.length === 0) {
    return normalizedBase;
  }
  const removeSet = new Set(collectTagFlagValues(remove));
  if (removeSet.size === 0) {
    return normalizedBase;
  }
  return normalizedBase.filter((tag) => !removeSet.has(tag));
}

// Agents and MCP callers frequently pass --tags as a JSON array (e.g.
// `--tags '["a","b"]'`). The MCP server normalizes that upstream, but direct
// CLI invocations used to write the raw bracket string into item metadata,
// silently corrupting tags. Accept JSON arrays of primitives transparently.
function coerceJsonTagArray(trimmed: string): string[] | null {
  if (!trimmed.startsWith("[")) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const parsedArray = parsed as unknown[];
  return parsedArray
    .map((entry) =>
      typeof entry === "string" ||
      typeof entry === "number" ||
      typeof entry === "boolean"
        ? String(entry)
        : "",
    )
    .filter((entry) => entry.length > 0);
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n/g, "\n");
}

function stripCodeFenceEnvelope(value: string): string {
  const normalized = normalizeLineEndings(value).trim();
  if (!normalized.startsWith("```")) {
    return value;
  }
  const lines = normalized.split("\n");
  if (lines.length < 2) {
    return value;
  }
  if (lines.at(-1)?.trim() !== "```") {
    return value;
  }
  return lines.slice(1, -1).join("\n");
}

/** Split a comma entry into segments, each with its parsed text and the raw source it came from. */
function splitCsvSegmentRanges(raw: string): Array<{ text: string; raw: string }> {
  const segments: Array<{ text: string; raw: string }> = [];
  let current = "";
  let start = 0;
  let inQuotes = false;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === "\\" && raw[index + 1] === ",") {
      current += ",";
      index += 1;
      continue;
    }
    if (char === "\\" && raw[index + 1] !== undefined) {
      current += `${char}${raw[index + 1]}`;
      index += 1;
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }
    if (char === "," && !inQuotes) {
      segments.push({ text: current, raw: raw.slice(start, index) });
      current = "";
      start = index + 1;
      continue;
    }
    current += char;
  }
  if (current.trim()) {
    segments.push({ text: current, raw: raw.slice(start) });
  }
  return segments;
}

function splitCsvSegments(raw: string): string[] {
  return splitCsvSegmentRanges(raw).map((segment) => segment.text);
}

/** One comma segment of a structured entry, split by {@link parseCsvKv}'s own quote and escape rules (pm-pwqiao). */
export interface StructuredEntrySegment {
  /** The segment as parsing read it, with escaped commas unescaped. */
  text: string;
  /** The segment's raw source text, escapes kept, for rebuilding an entry the parser reads identically. */
  raw: string;
  /** The identifier-shaped key the segment opens, when it opens one. */
  key?: string;
  /** The key's value as parseCsvKv decodes it (trimmed and unquoted), when the segment opens a key. */
  value?: string;
}

/** Split a single-line structured entry into segments the way parseCsvKv does, so a diagnosis reads the entry as the parser did. */
export function splitStructuredEntrySegments(raw: string): StructuredEntrySegment[] {
  return splitCsvSegmentRanges(raw.trim()).map(({ text, raw: source }) => {
    const delimiterIndex = findKeyValueDelimiter(text);
    const key = text.slice(0, Math.max(delimiterIndex, 0)).trim();
    return CSV_KEY_PATTERN.test(key)
      ? { text, raw: source, key, value: unquoteValue(text.slice(delimiterIndex + 1).trim()) }
      : { text, raw: source };
  });
}

function unquoteValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === "string") return parsed;
    } catch {
      // Preserve the legacy permissive quoted-value parser for non-JSON input.
    }
    return trimmed.slice(1, -1).replace(/\\"/g, '"');
  }
  return value;
}

function findKeyValueDelimiter(segment: string): number {
  const equalsIndex = segment.indexOf("=");
  const colonIndex = segment.indexOf(":");
  const hasEquals = equalsIndex >= 0;
  const hasColon = colonIndex >= 0;
  if (hasEquals && hasColon) {
    return Math.min(equalsIndex, colonIndex);
  }
  if (hasEquals) {
    return equalsIndex;
  }
  if (hasColon) {
    return colonIndex;
  }
  return -1;
}

function buildOptionSpecificKvGuidance(
  raw: string,
  optionName: string,
): string {
  if (optionName === "--add" || optionName === "--add-glob") {
    const looksLikePath =
      /[./\\]/.test(raw) || /\.[a-z]{1,6}$/i.test(raw.trim());
    if (looksLikePath) {
      return "For file/doc paths use: path=<file-path>[,scope=project|global]. The scope field is optional and defaults to project (example: path=src/api.ts or path=README.md,scope=project). ";
    }
  }
  if (optionName !== "--event") {
    return "";
  }
  const lowered = raw.toLowerCase();
  const recurrenceHint =
    lowered.includes("recur_") || lowered.includes("recurrence")
      ? ' Recurrence list values must stay in one field and use "|" delimiters (for example recur_by_weekday=mon|wed or recur_by_month_day=1|15).'
      : "";
  const weekdayAliasHint = lowered.includes("recur_byweekday")
    ? " Use recur_by_weekday (with underscores) for weekday recurrence filters."
    : "";
  return `${recurrenceHint}${weekdayAliasHint}`;
}

function buildInvalidKvMessage(raw: string, optionName: string): string {
  const condensed = raw.replaceAll(/\s+/g, " ").trim();
  const preview =
    condensed.length > 160 ? `${condensed.slice(0, 157)}...` : condensed;
  const optionSpecificGuidance = buildOptionSpecificKvGuidance(raw, optionName);
  return (
    `Invalid ${optionName} value "${preview}". Expected key=value entries separated by commas. ` +
    optionSpecificGuidance +
    'Also accepts markdown-style key/value lines (for example "- path: README.md"). ' +
    `Use ${optionName} ${STDIN_TOKEN} to read piped stdin input.`
  );
}

/**
 * Refuse a key that one structured entry already set (pm-oglm0t). An entry
 * stores one value per key, so a repeat would silently replace the earlier
 * value: prose such as `note=moved here, path: b.txt` would relink b.txt.
 * Keys compare case-insensitively, matching how readers normalize them.
 */
function assertKeyNotRepeated(
  result: Record<string, string>,
  key: string,
  raw: string,
  optionName: string,
): void {
  const repeated = Object.keys(result).find(
    (existing) => existing.toLowerCase() === key.toLowerCase(),
  );
  if (repeated === undefined) return;
  throw new PmCliError(
    `${optionName} sets key "${key}" more than once in one entry, so the later value would silently replace the earlier one.`,
    EXIT_CODE.USAGE,
    {
      code: "structured_entry_key_repeated",
      flag: optionName,
      value: raw,
      required: `Give each key once per ${optionName} entry. Repeat ${optionName} for another entry; if the repeated key belongs to prose, quote that value or pass it through its standalone flag.`,
      why: "A structured entry keeps one value per key, so accepting a repeat would store data the author did not intend without any refusal.",
      details: { repeated_key: key, first_key: repeated },
    },
  );
}

function parseMarkdownKeyValueLines(
  raw: string,
  optionName: string,
): Record<string, string> | null {
  const normalized = stripCodeFenceEnvelope(raw).trim();
  if (normalized.length === 0) {
    return null;
  }
  if (
    !normalized.includes("\n") &&
    !normalized.startsWith("-") &&
    !normalized.startsWith("*") &&
    !normalized.startsWith("+")
  ) {
    return null;
  }

  const result: Record<string, string> = {};
  let activeKey: string | undefined;
  const lines = normalizeLineEndings(normalized)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (const line of lines) {
    const match = line.match(/^(?:[-*+]\s+)?([a-zA-Z0-9_.-]+)\s*(=|:)\s*(.*)$/);
    if (match) {
      const key = match[1].trim();
      assertKeyNotRepeated(result, key, raw, optionName);
      result[key] = unquoteValue(match[3].trim());
      activeKey = key;
      continue;
    }
    if (activeKey && CONTINUABLE_VALUE_KEYS.has(activeKey.toLowerCase())) {
      result[activeKey] = `${result[activeKey]}\n${line}`;
      continue;
    }
    return null;
  }

  return result;
}

/** Implements parse csv kv for the public runtime surface of this module. */
export function parseCsvKv(
  raw: string,
  optionName: string,
): Record<string, string> {
  const trimmed = stripCodeFenceEnvelope(raw).trim();
  if (!trimmed) {
    throw new PmCliError(`${optionName} cannot be empty`, EXIT_CODE.USAGE);
  }

  const markdownStyle = parseMarkdownKeyValueLines(trimmed, optionName);
  if (markdownStyle) {
    return markdownStyle;
  }

  const result: Record<string, string> = {};
  let activeKey: string | undefined;
  const segments = splitCsvSegments(trimmed);

  for (const segment of segments) {
    const delimiterIndex = findKeyValueDelimiter(segment);
    // Prose such as "a, b) c. Related: d" is a continuation, not a new key:
    // only an identifier-shaped token can open a key inside a continuable value.
    // An empty key stays a usage error.
    const candidateKey = segment.slice(0, Math.max(delimiterIndex, 0)).trim();
    if (
      candidateKey !== "" &&
      activeKey !== undefined &&
      CONTINUABLE_VALUE_KEYS.has(activeKey.toLowerCase()) &&
      !CSV_KEY_PATTERN.test(candidateKey)
    ) {
      result[activeKey] = `${result[activeKey]},${segment}`;
      continue;
    }
    if (delimiterIndex >= 0) {
      const key = segment.slice(0, delimiterIndex).trim();
      if (!key) {
        throw new PmCliError(
          buildInvalidKvMessage(raw, optionName),
          EXIT_CODE.USAGE,
        );
      }
      const value = unquoteValue(segment.slice(delimiterIndex + 1).trim());
      assertKeyNotRepeated(result, key, raw, optionName);
      result[key] = value;
      activeKey = key;
      continue;
    }
    if (activeKey && CONTINUABLE_VALUE_KEYS.has(activeKey.toLowerCase())) {
      result[activeKey] = `${result[activeKey]},${segment}`;
      continue;
    }
    throw new PmCliError(
      buildInvalidKvMessage(raw, optionName),
      EXIT_CODE.USAGE,
    );
  }

  return result;
}

const WINDOWS_ABSOLUTE_PATH_PATTERN = /^[A-Za-z]:[\\/]/;
const GENERIC_LEADING_KV_KEY_PATTERN =
  /^(?:[-*+]\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=/;

/**
 * Detect a CSV/markdown entry that opens with a generic `key=` token even when
 * that key is unknown (e.g. a typo like `lable=main,path=README.md`). Callers
 * combine this with their known-key prefix check so a first-key typo is routed
 * through structured parsing and rejected by {@link assertNoUnknownCsvKeys}
 * (GH-258) instead of being silently swallowed as a bare path/value.
 *
 * Windows absolute paths (`C:\…`) are excluded so a drive-lettered bare path is
 * never misread as a `C=…` key/value entry.
 */
export function looksLikeGenericKeyValueEntry(raw: string): boolean {
  const trimmed = raw.trim();
  if (WINDOWS_ABSOLUTE_PATH_PATTERN.test(trimmed)) {
    return false;
  }
  return GENERIC_LEADING_KV_KEY_PATTERN.test(trimmed);
}

/** Refuse a comma-bearing bare value whose meaning depends on guessing whether the comma separates values or belongs to one value. */
export function assertNoAmbiguousBareCommaEntry(
  raw: string,
  optionName: string,
  noun: string,
  structured: boolean,
): void {
  if (structured || !raw.includes(",")) return;
  throw new PmCliError(
    `${optionName} received an ambiguous comma-bearing bare ${noun}. Repeat ${optionName} for multiple values, or quote or escape literal commas in a structured key=<value> entry.`,
    EXIT_CODE.USAGE,
    {
      code: "bare_comma_entry_ambiguous",
      required: `Use one ${optionName} per bare ${noun}, or quote or escape literal commas in a structured key=<value> entry.`,
    },
  );
}

/**
 * Reject any key in a parsed CSV/markdown key/value map that is not part of the
 * caller's allowed-key contract, mirroring the strict `test --add` behavior
 * (see linked-test-parsers). This closes the cross-command consistency defect
 * (GH-258) where structured link/metadata parsers silently DROPPED typoed keys
 * (e.g. `lable=` instead of `label=`), storing data the author never intended.
 *
 * Comparison is case-insensitive so a key the downstream reader would accept
 * (e.g. `Path`) is never falsely rejected; the emitted "Allowed keys" list
 * preserves the canonical casing the caller passes in. Recognized keys are then
 * normalized in-place to their lowercase canonical form so downstream readers
 * (`kv.path`, `kv.id`, `kv.at`, …) see the value even when the input used mixed
 * casing — otherwise `Path=README.md` would pass validation yet read back as an
 * undefined `path` and surface a confusing "requires path" error. A key that
 * collides with another after normalization (e.g. `path=a,Path=b`) is rejected.
 *
 * Parsers with an intentional plaintext fallback (`--comment`/`--note`/
 * `--learning`, annotation `--add`) deliberately do NOT call this — there an
 * unrecognized key means "treat the whole entry as plaintext", not an error.
 */
export function assertNoUnknownCsvKeys(
  kv: Record<string, string>,
  optionName: string,
  allowedKeys: readonly string[],
): void {
  const allowed = new Set(allowedKeys.map((key) => key.toLowerCase()));
  const unknownKeys = Object.keys(kv).filter(
    (key) => !allowed.has(key.toLowerCase()),
  );
  if (unknownKeys.length > 0) {
    throw new PmCliError(
      `${optionName} does not recognize key${unknownKeys.length > 1 ? "s" : ""} ${unknownKeys
        .map((key) => `"${key}"`)
        .join(", ")}. Allowed keys: ${allowedKeys.join(", ")}.`,
      EXIT_CODE.USAGE,
    );
  }
  for (const key of Object.keys(kv)) {
    const normalizedKey = key.toLowerCase();
    if (normalizedKey === key) {
      continue;
    }
    if (Object.hasOwn(kv, normalizedKey)) {
      throw new PmCliError(
        `${optionName} provides key "${key}" more than once after case normalization.`,
        EXIT_CODE.USAGE,
      );
    }
    kv[normalizedKey] = kv[key];
    delete kv[key];
  }
}

async function readStdinText(optionName: string): Promise<string> {
  if (process.stdin.isTTY === true) {
    throw new PmCliError(
      `${optionName} value "${STDIN_TOKEN}" requires piped stdin input. Pipe content into the command, or end manual stdin with Ctrl+D (Unix/macOS) or Ctrl+Z then Enter (Windows).`,
      EXIT_CODE.USAGE,
    );
  }
  process.stdin.setEncoding("utf8");
  return await new Promise<string>((resolve, reject) => {
    let input = "";
    process.stdin.on("data", (chunk: string) => {
      input += chunk;
    });
    process.stdin.on("end", () => {
      resolve(normalizeLineEndings(input));
    });
    process.stdin.on("error", (error) => {
      reject(error);
    });
  });
}

/** Documents the stdin token resolver payload exchanged by command, SDK, and package integrations. */
export interface StdinTokenResolver {
  /** Value that configures or reports resolve value for this contract. */
  resolveValue(
    value: string | undefined,
    optionName: string,
    resolveToken?: boolean,
  ): Promise<string | undefined>;
  /** Value that configures or reports resolve list for this contract. */
  resolveList(
    values: string[] | undefined,
    optionName: string,
    resolveToken?: boolean,
  ): Promise<string[] | undefined>;
}

const ALL_MUTATION_STDIN_FIELDS = Symbol("all-mutation-stdin-fields");
const literalStdinTokenFields = new WeakMap<
  object,
  typeof ALL_MUTATION_STDIN_FIELDS | ReadonlySet<PropertyKey>
>();

/** Default domain operations to literal SDK data; only CLI adapters opt into sentinel decoding. */
export function preserveSdkMutationInput<T extends object>(options: T): T {
  return isCliMutationInput(options) ? options : preserveLiteralMutationInput(preserveMutationStdinTokenLiterals({ ...options }));
}

/** Mark transport-decoded options whose dash values are data, not stdin tokens. */
export function preserveMutationStdinTokenLiterals<T extends object>(
  options: T,
): T {
  literalStdinTokenFields.set(options, ALL_MUTATION_STDIN_FIELDS);
  return options;
}

/** Mark selected mutation fields whose dash values are literal transport data. */
export function preserveMutationStdinTokenFields<T extends object>(
  options: T,
  fields: readonly PropertyKey[],
): T {
  const current = literalStdinTokenFields.get(options);
  if (current === ALL_MUTATION_STDIN_FIELDS) return options;
  literalStdinTokenFields.set(
    options,
    new Set([...(current ?? []), ...fields]),
  );
  return options;
}

/** Copy the complete mutation stdin-token policy across an option clone. */
export function transferMutationStdinTokenPolicy<T extends object>(
  source: object,
  target: T,
): T {
  transferLiteralMutationInput(source, target);
  const policy = literalStdinTokenFields.get(source);
  if (policy === undefined) return target;
  literalStdinTokenFields.set(
    target,
    policy === ALL_MUTATION_STDIN_FIELDS ? policy : new Set(policy),
  );
  return target;
}

/** Add a source mutation stdin-token policy without weakening the target. */
export function overlayMutationStdinTokenPolicy<T extends object>(
  source: object,
  target: T,
): T {
  const sourcePolicy = literalStdinTokenFields.get(source);
  const targetPolicy = literalStdinTokenFields.get(target);
  if (
    sourcePolicy === undefined ||
    targetPolicy === ALL_MUTATION_STDIN_FIELDS
  ) {
    return target;
  }
  if (sourcePolicy === ALL_MUTATION_STDIN_FIELDS) {
    literalStdinTokenFields.set(target, sourcePolicy);
    return target;
  }
  literalStdinTokenFields.set(
    target,
    new Set([...(targetPolicy ?? []), ...sourcePolicy]),
  );
  return target;
}

/** Report whether lifecycle input should interpret dash values as stdin tokens. */
export function shouldResolveMutationStdinTokens(options: object): boolean {
  return literalStdinTokenFields.get(options) !== ALL_MUTATION_STDIN_FIELDS;
}

/** Report whether one mutation field should interpret dash as a stdin token. */
export function shouldResolveMutationStdinTokenField(
  options: object,
  field: PropertyKey,
): boolean {
  const literalFields = literalStdinTokenFields.get(options);
  return (
    literalFields !== ALL_MUTATION_STDIN_FIELDS && !literalFields?.has(field)
  );
}

/** Refuse competing stdin-token fields before any resolver starts reading. */
export function assertSingleStdinTokenConsumer(
  candidates: readonly {
    value: string | readonly string[] | undefined;
    optionName: string;
    resolveToken?: boolean;
  }[],
): void {
  let stdinConsumerOption: string | undefined;
  for (const candidate of candidates) {
    if (candidate.resolveToken === false || candidate.value === undefined) {
      continue;
    }
    const values = Array.isArray(candidate.value)
      ? candidate.value
      : [candidate.value];
    const tokenCount = values.filter(
      (value) => value.trim() === STDIN_TOKEN,
    ).length;
    if (tokenCount > 1) {
      throw new PmCliError(
        `${candidate.optionName} accepts "${STDIN_TOKEN}" stdin token at most once per command invocation`,
        EXIT_CODE.USAGE,
      );
    }
    if (tokenCount === 0) continue;
    if (
      stdinConsumerOption !== undefined &&
      stdinConsumerOption !== candidate.optionName
    ) {
      throw new PmCliError(
        `Only one option may use "${STDIN_TOKEN}" stdin token per command invocation. Already used by ${stdinConsumerOption}.`,
        EXIT_CODE.USAGE,
      );
    }
    stdinConsumerOption = candidate.optionName;
  }
}

/** Resolve a typed mutation option bag only after its complete stdin plan is conflict-free. */
export async function resolveMutationStdinTokenFields<T extends object>(
  options: T,
  scalarFields: readonly (readonly [keyof T & string, string])[],
  listFields: readonly (readonly [keyof T & string, string])[],
): Promise<T> {
  const source = options as Record<string, unknown>;
  const definitions = [...scalarFields, ...listFields];
  assertSingleStdinTokenConsumer(
    definitions.map(([field, optionName]) => ({
      value: source[field] as string | readonly string[] | undefined,
      optionName,
      resolveToken: shouldResolveMutationStdinTokenField(options, field),
    })),
  );
  const stdinResolver = createStdinTokenResolver();
  const resolved = { ...source };
  for (const [field, optionName] of scalarFields) {
    resolved[field] = await stdinResolver.resolveValue(
      source[field] as string | undefined,
      optionName,
      shouldResolveMutationStdinTokenField(options, field),
    );
  }
  for (const [field, optionName] of listFields) {
    resolved[field] = await stdinResolver.resolveList(
      source[field] as string[] | undefined,
      optionName,
      shouldResolveMutationStdinTokenField(options, field),
    );
  }
  return preserveMutationStdinTokenLiterals(transferMutationStdinTokenPolicy(options, resolved as T));
}

/** Implements create stdin token resolver for the public runtime surface of this module. */
export function createStdinTokenResolver(): StdinTokenResolver {
  let stdinValuePromise: Promise<string> | undefined;
  let stdinConsumerOption: string | undefined;

  const consumeStdin = async (optionName: string): Promise<string> => {
    if (stdinConsumerOption && stdinConsumerOption !== optionName) {
      throw new PmCliError(
        `Only one option may use "${STDIN_TOKEN}" stdin token per command invocation. Already used by ${stdinConsumerOption}.`,
        EXIT_CODE.USAGE,
      );
    }
    stdinConsumerOption = optionName;
    if (!stdinValuePromise) {
      stdinValuePromise = readStdinText(optionName);
    }
    return await stdinValuePromise;
  };

  const resolveValue = async (
    value: string | undefined,
    optionName: string,
    resolveToken = true,
  ): Promise<string | undefined> => {
    if (!resolveToken) return value;
    if (value === undefined) {
      return undefined;
    }
    if (value.trim() !== STDIN_TOKEN) {
      return value;
    }
    return await consumeStdin(optionName);
  };

  const resolveList = async (
    values: string[] | undefined,
    optionName: string,
    resolveToken = true,
  ): Promise<string[] | undefined> => {
    if (!resolveToken) return values;
    if (!values) {
      return undefined;
    }
    const tokenIndexes = values
      .map((entry, index) => (entry.trim() === STDIN_TOKEN ? index : -1))
      .filter((index) => index >= 0);
    if (tokenIndexes.length === 0) {
      return values;
    }
    if (tokenIndexes.length > 1) {
      throw new PmCliError(
        `${optionName} accepts "${STDIN_TOKEN}" stdin token at most once per command invocation`,
        EXIT_CODE.USAGE,
      );
    }
    const stdinValue = await consumeStdin(optionName);
    const next = [...values];
    next[tokenIndexes[0]] = stdinValue;
    return next;
  };

  return {
    resolveValue,
    resolveList,
  };
}

/** Implements parse optional number for the public runtime surface of this module. */
export function parseOptionalNumber(raw: string, optionName: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new PmCliError(
      `Invalid ${optionName} value "${raw}"`,
      EXIT_CODE.USAGE,
    );
  }
  return value;
}

/** Parse a non-negative integer option such as an item duration estimate. */
export function parseOptionalNonNegativeInteger(
  raw: string,
  optionName: string,
): number {
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (trimmed === "" || !Number.isInteger(value) || value < 0) {
    throw new PmCliError(
      `Invalid ${optionName} value "${raw}". Expected a non-negative integer.`,
      EXIT_CODE.USAGE,
    );
  }
  return value;
}

/** Public contract for test only, shared by SDK and presentation-layer consumers. */
export const _testOnly = {
  coerceJsonTagArray,
  stripCodeFenceEnvelope,
  parseMarkdownKeyValueLines,
};
