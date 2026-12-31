/**
 * @module sdk/mutation-guard
 *
 * Provides SDK-first pre-write provenance and secret-detection guardrails for
 * CLI, MCP, and package-owned mutation dispatchers.
 */
import {
  SECRET_RULES,
  acceptsStructuredValue,
  createSecretDecodedText,
  findSecretRuleMatches,
  isNumericMetadataKey,
  keepSecretMatchDecodedSource,
  mayNameCredential,
  parsesAsJson,
  rulesThatMayReport,
  secretMatchDecodedSource,
  structuredKeyShape,
  type SecretNormalizationKind,
  type SecretRule,
  type SecretRuleCategory,
  type SecretRuleMatch,
  type SecretDecodedText,
  type SecretStructuredSpelling,
} from "../core/shared/secret-rules.js";
export type { SecretNormalizationKind } from "../core/shared/secret-rules.js";
import { EXIT_CODE } from "../core/shared/constants.js";
import { PmCliError, type PmCliErrorDetailValue } from "../core/shared/errors.js";

/** Configurable handling mode for credential-shaped mutation content. */
export type SecretGuardMode = "off" | "advise" | "block";

/** Settings consumed by the shared mutation guard. */
export interface MutationGuardSettings {
  /** Reject mutations whose effective author is empty or `unknown`. */
  require_attributed_author: boolean;
  /** Detection policy for credential-shaped text. */
  secret_guard: SecretGuardMode;
  /** Age threshold used by stale in-progress governance checks. */
  stale_in_progress_hours: number;
}

/**
 * Stable identifier of one secret-guard detector. The union gains a member
 * whenever a detector is added, so decide findings through
 * {@link SecretGuardPolicy} instead of an exhaustive record over it.
 */
export type SecretGuardRule = SecretGuardFinding["rule"];

/**
 * Stable family of a detector: `credential` for secrets that grant access,
 * `network` for private infrastructure addresses and `path` for local paths
 * that reveal an account. A new detector joins an existing category, and a new
 * category is a declared SDK contract change (pm-gh1749).
 */
export type SecretGuardRuleCategory = "credential" | "network" | "path";

// Spelled out above so the SDK surface snapshot records the literals; this
// fails to compile when the rule inventory's category set drifts from it.
const CATEGORY_SETS_MATCH: [SecretRuleCategory] extends [SecretGuardRuleCategory]
  ? [SecretGuardRuleCategory] extends [SecretRuleCategory] ? true : never
  : never = true;
void CATEGORY_SETS_MATCH;

/** One redacted credential-shaped match. Secret values are never returned. */
export interface SecretGuardFinding {
  /** Stable detector identifier suitable for tests and telemetry; see {@link SecretGuardRule}. */
  rule: (typeof SECRET_RULES)[number]["mutationRule"];
  /**
   * Object path or argument index containing the match. A property name that a
   * rule matches is never repeated in a path: its segment is the positional
   * placeholder `[key <n>]`, its index among the object's own entries
   * (pm-x07qz2). Other property names appear as written, including a name
   * that merely equals a value another rule flags.
   */
  path: string;
  /** The match is in the property name at `path`, not in the value it holds. */
  property_name?: true;
  /** Detection-only transformations, without original or decoded coordinate values. */
  normalizations?: SecretNormalizationKind[];
  /**
   * The value could not be inspected completely and requires explicit review:
   * remaining encoded input exceeded the finite inspection envelope, or the
   * value was too large for the rule's pattern to judge.
   */
  normalization_incomplete?: true;
  /**
   * Value-free location of the match, present when the scan was asked for
   * locations ({@link ScanMutationSecretsOptions.locations}); see
   * {@link SecretGuardLocation}. Unlike `path`, it never repeats a property
   * name, so it is safe in a refusal shown to a user (GH-1816).
   */
  location?: SecretGuardLocation;
}

/**
 * A value-free location: `$` for the scanned payload, then one segment per
 * step. `[key <n>]` enters an object by the position of one of its entries,
 * never by its name: for a payload object the entry's index in
 * `Object.entries(object)`, for a JSON document the member's position as
 * written. `[<n>]` enters an array by index. `<json>` enters the JSON
 * document the string reached so far holds, so the segments after it address
 * that document: a match inside JSON text is located at its member or
 * element, and inside an escaped JSON string that itself holds a document, one
 * `<json>` level deeper. Text that is not one whole JSON object or array
 * (prose around a snippet) is located at the string that contains it. Read
 * the steps with {@link parseSecretGuardLocation}.
 */
export type SecretGuardLocation = string;

/** One step of a {@link SecretGuardLocation}. */
export type SecretGuardLocationStep =
  | {
    /** The step enters an object by the position of one of its entries. */
    kind: "member";
    /** Index of the entry in `Object.entries(object)`, or the member's position as written in a JSON document. */
    position: number;
  }
  | {
    /** The step enters an array by index. */
    kind: "element";
    /** Array index. */
    index: number;
  }
  | {
    /** The step enters the JSON document that the string reached so far holds. */
    kind: "json";
  };

/** How {@link scanMutationSecrets} reports. */
export interface ScanMutationSecretsOptions {
  /** Also report each finding's value-free {@link SecretGuardFinding.location}. */
  locations?: boolean;
}

/** Result of a non-blocking or bypassed mutation guard evaluation. */
export interface MutationGuardResult {
  /** Effective author accepted by the guard. */
  author: string;
  /** Redacted detector matches. */
  findings: SecretGuardFinding[];
  /** Stable warning strings safe for stderr and structured warning arrays. */
  warnings: string[];
  /** Whether an explicit force override bypassed blocking secret policy. */
  override_applied: boolean;
}

/** Input accepted by the shared mutation guard. */
export interface EvaluateMutationGuardOptions {
  /** Effective mutation author after normal CLI/SDK precedence resolution. */
  author: string;
  /**
   * Arbitrary mutation payload. String leaves and property names are
   * inspected on their own, and a leaf under a property whose name ends with a
   * credential key is also judged as that key's value, as in its JSON spelling
   * `{"<name>": <value>}`.
   */
  payload: unknown;
  /** Workspace guard settings. */
  settings: MutationGuardSettings;
  /** Explicit, caller-visible override for a blocking secret finding. */
  force?: boolean;
  /** Also report each returned finding's value-free {@link SecretGuardFinding.location}. */
  locations?: boolean;
}

/**
 * Value-free projection of one finding, as a blocked mutation carries it: the
 * finding without its `path`, so no field repeats a property name or a value.
 */
export type SecretGuardBlockedFinding = Omit<SecretGuardFinding, "path" | "location"> & {
  /** Value-free location of the match. */
  location: SecretGuardLocation;
};

/**
 * Diagnostics a `mutation_secret_guard_blocked` error carries under
 * `context.details.secret_guard` (GH-1816); read them with
 * {@link readSecretGuardBlockedFindings}.
 */
export interface SecretGuardBlockedDetails {
  /** Number of findings that blocked the mutation. */
  finding_count: number;
  /** Findings in scan order, bounded so the host renders the diagnostics whole. */
  findings: SecretGuardBlockedFinding[];
  /** Findings counted in `finding_count` but left out of `findings`. */
  findings_omitted: number;
}

/** Audit stream a native mutation must append when it changes durable state. */
export type MutationHistoryScope =
  | "item"
  | "workspace"
  | "history"
  | "conditional";

/** Executable provenance contract for one native state-changing action. */
export interface MutationActionContract {
  /** Canonical CLI/SDK/MCP action name. */
  action: string;
  /** Audit stream required when the action changes durable state. */
  history_scope: MutationHistoryScope;
}

/**
 * Canonical native mutation inventory shared by guard dispatch, history
 * completeness gates, and integration hosts. `conditional` actions combine
 * read/diagnostic and write modes; they require history only when a durable
 * mutation occurs.
 */
export const PM_MUTATION_ACTION_CONTRACTS = [
  { action: "append", history_scope: "item" },
  { action: "claim", history_scope: "item" },
  { action: "close", history_scope: "item" },
  { action: "close-many", history_scope: "item" },
  { action: "close-task", history_scope: "item" },
  { action: "comments", history_scope: "conditional" },
  { action: "config", history_scope: "conditional" },
  { action: "copy", history_scope: "item" },
  { action: "create", history_scope: "item" },
  { action: "delete", history_scope: "item" },
  { action: "deps", history_scope: "conditional" },
  { action: "discover", history_scope: "item" },
  { action: "docs", history_scope: "conditional" },
  { action: "files", history_scope: "conditional" },
  { action: "focus", history_scope: "conditional" },
  { action: "gc", history_scope: "conditional" },
  { action: "history-compact", history_scope: "history" },
  { action: "history-author-acknowledge", history_scope: "workspace" },
  { action: "history-redact", history_scope: "history" },
  { action: "history-repair", history_scope: "history" },
  { action: "init", history_scope: "workspace" },
  { action: "install", history_scope: "conditional" },
  { action: "learnings", history_scope: "conditional" },
  { action: "notes", history_scope: "conditional" },
  { action: "package", history_scope: "conditional" },
  { action: "pause-task", history_scope: "item" },
  { action: "plan", history_scope: "conditional" },
  { action: "profile", history_scope: "conditional" },
  { action: "release", history_scope: "item" },
  { action: "restore", history_scope: "item" },
  { action: "schema", history_scope: "conditional" },
  { action: "start-task", history_scope: "item" },
  { action: "templates", history_scope: "conditional" },
  { action: "test", history_scope: "conditional" },
  { action: "test-all", history_scope: "conditional" },
  { action: "update", history_scope: "item" },
  { action: "update-many", history_scope: "item" },
  { action: "upgrade", history_scope: "conditional" },
] as const satisfies readonly MutationActionContract[];

const MUTATION_ACTION_CONTRACTS_BY_NAME: ReadonlyMap<
  string,
  MutationActionContract
> = new Map(
  PM_MUTATION_ACTION_CONTRACTS.map((contract) => [
    contract.action,
    contract as MutationActionContract,
  ]),
);

/** One payload value waiting to be walked, with its path. */
interface PayloadStep {
  /** Payload value. */
  value: unknown;
  /** Payload path of the value. */
  path: string;
  /** Value-free location of the value: its path with every property name written positionally. */
  location: string;
  /**
   * Structural identity of the value's location, interned per scan from its
   * parent's identity and its entry position, so two locations that render
   * the same path (a flagged name's `[key 0]` placeholder and a literal
   * property named `x[key 0]`) never collapse into one finding, and the
   * identity stays short however long or deep the names above it are.
   */
  identity: number;
}

/** A canonical array index property name (`0`, `17`), never `01`, `-1` or `length`. */
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/u;
/** Array indices stop below 2^32 - 1; a larger numeric key is an ordinary property. */
const MAX_ARRAY_INDEX = 2 ** 32 - 2;

/** Whether an own property name of an array is one of its elements. */
function isArrayIndex(key: string): boolean {
  return ARRAY_INDEX.test(key) && Number(key) <= MAX_ARRAY_INDEX;
}

/** One rule that matches a string, with its inspection provenance. */
interface RuleMatch {
  /** The matching rule. */
  readonly rule: (typeof SECRET_RULES)[number];
  /** The first match, carrying any normalization provenance. */
  readonly match: SecretRuleMatch;
}

/** One own entry of an array or object, read once per scan. */
interface PayloadEntry {
  /** Property name, or the array index as a string. */
  readonly name: string;
  /** Entry value. */
  readonly value: unknown;
  /**
   * Path segment: `[<index>]` for an array element, `.<name>` for a property,
   * and the positional placeholder `[key <n>]` for a property name that a rule
   * matches, so a finding path never repeats credential text (pm-x07qz2).
   */
  readonly segment: string;
  /** Value-free location segment: `[<index>]` for an array element, `[key <n>]` for every property, flagged or not. */
  readonly locator: string;
  /** Rules that match the property name itself; always empty for an array element. */
  readonly nameMatches: readonly RuleMatch[];
  /** Position among the object's own entries, which with the parent's identity locates the entry. */
  readonly position: number;
}

/** Per-scan state shared by both passes: each object's entries, and each distinct property name's matches. */
interface ScanCache {
  readonly entries: WeakMap<object, readonly PayloadEntry[]>;
  readonly names: Map<string, readonly RuleMatch[]>;
  /** The identity of each location's first entry; its other entries follow in order. */
  readonly locations: Map<number, number>;
  /** Identities given out so far; the root has 0. */
  identities: number;
  /** Whether some property name of the payload can name a credential, without which no member is judged by its name. */
  namesCredential: boolean;
  /** Whether findings report locations, so a text match is also located inside the JSON document its string holds. */
  readonly locate: boolean;
}

const NO_MATCHES: readonly RuleMatch[] = [];

/** Every rule that matches `value` on its own text, in inventory order. */
function ruleMatches(value: string): readonly RuleMatch[] {
  const rules = rulesThatMayReport(value, SECRET_RULES);
  if (rules.length === 0) return NO_MATCHES;
  const matches: RuleMatch[] = [];
  // One decode node per judged string, so its escaped JSON strings are decoded once for every rule (pm-rzojed).
  const decoded = createSecretDecodedText(value);
  for (const rule of rules) {
    const match = preflightRuleMatch(rule, value, decoded);
    if (match) matches.push({ rule, match });
  }
  return matches;
}

/** A property name is judged once per scan, however many objects repeat it. */
function nameMatches(name: string, cache: ScanCache): readonly RuleMatch[] {
  let matches = cache.names.get(name);
  if (matches === undefined) {
    matches = ruleMatches(name);
    cache.names.set(name, matches);
    cache.namesCredential ||= mayNameCredential(name);
  }
  return matches;
}

/**
 * The own entries of an array or object, in order, read once per scan, so
 * both passes judge the same values and a getter that changes or throws on a
 * later read cannot discard findings already made. An array is read through
 * its own index properties, enumerable or not (as a length-based walk or
 * JSON.stringify reads them), never through its own (possibly overridden)
 * methods, so holes are skipped and a sparse array with a huge length costs
 * only its present elements.
 */
function ownEntries(value: object, cache: ScanCache): readonly PayloadEntry[] {
  let entries = cache.entries.get(value);
  if (entries === undefined) {
    entries = Array.isArray(value)
      ? Object.getOwnPropertyNames(value).filter(isArrayIndex)
        .map((name, position) => ({ name, value: (value as unknown[])[Number(name)], segment: `[${name}]`, locator: `[${name}]`, nameMatches: [], position }))
      : Object.entries(value).map(([name, entry], position) => {
        const matches = nameMatches(name, cache);
        const locator = `[key ${position}]`;
        return { name, value: entry, segment: matches.length > 0 ? locator : `.${name}`, locator, nameMatches: matches, position };
      });
    cache.entries.set(value, entries);
  }
  return entries;
}

/** A finding for `match`, at `path`, keeping its inspection provenance. */
function findingFor({ rule, match }: RuleMatch, path: string, propertyName: boolean): SecretGuardFinding {
  const finding: SecretGuardFinding = { rule: rule.mutationRule, path };
  if (propertyName) finding.property_name = true;
  if (match.normalizations) finding.normalizations = match.normalizations;
  if (match.normalization_incomplete) finding.normalization_incomplete = true;
  return finding;
}

/** Push in reverse, one at a time, so the first child is walked first and a wide object never spreads into one call. */
function pushReversed<T>(pending: T[], children: readonly T[]): void {
  for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]!);
}

/** A rule's first match, keeping incomplete inspection anywhere in the leaf; a value too large to judge is reported for review. */
function preflightRuleMatch(rule: SecretRule, value: string, decoded: SecretDecodedText): SecretRuleMatch | undefined {
  try {
    return firstRuleMatch(rule, value, decoded);
  } catch (error) {
    return judgeTooLarge(error);
  }
}

/**
 * A rule whose pattern exhausts the regex stack on a value (a value of
 * millions of characters) cannot judge it. That value is reported for review
 * under the rule, so one oversized leaf fails closed for itself instead of the
 * error making the whole scan fail open. Any other error still propagates.
 */
function judgeTooLarge(error: unknown): SecretRuleMatch {
  if (!(error instanceof RangeError)) throw error;
  return { index: 0, normalization_incomplete: true };
}

/**
 * The first match of a rule, keeping incomplete inspection anywhere in the
 * leaf: an incomplete match after an ordinary one still needs review whatever
 * the policy says about the rule, so the scan goes on until it finds one. A
 * leaf with no match is scanned to its end anyway, so the scan stays linear.
 */
function firstRuleMatch(rule: SecretRule, value: string, decoded: SecretDecodedText): SecretRuleMatch | undefined {
  // A mutation payload string is also judged as the text each escaped JSON string in it encodes (pm-rzojed).
  const matches = findSecretRuleMatches(rule, value, { decodeStrings: true, decoded });
  const first = matches.next().value;
  if (!first || first.normalization_incomplete) return first;
  for (const later of matches) {
    if (later.normalization_incomplete) {
      const merged: SecretRuleMatch = {
        ...first,
        normalizations: [...new Set([first.normalizations, later.normalizations].flatMap((kinds) => kinds ?? []))],
        normalization_incomplete: true,
      };
      return keepSecretMatchDecodedSource(merged, first);
    }
  }
  return first;
}

/**
 * Judge every string leaf and every property name by every rule on its own
 * text, depth first, visiting each object only once; a property name is
 * judged where its object is entered, before the values under it. The walk
 * keeps its own stack, so payload depth is never limited by the call stack
 * (pm-wq9njf) and a deep payload cannot make the scan fail open.
 */
function scanStringLeaves(payload: unknown, cache: ScanCache): LocatedFinding[] {
  const findings: LocatedFinding[] = [];
  const seen = new WeakSet<object>();
  const pending: PayloadStep[] = [{ value: payload, path: "$", location: "$", identity: ROOT_LOCATION }];
  for (let step = pending.pop(); step !== undefined; step = pending.pop()) {
    const { value, path, location, identity } = step;
    if (typeof value === "string") {
      findings.push(...leafFindings(value, step, cache));
    } else if (typeof value === "object" && value !== null && !seen.has(value)) {
      seen.add(value);
      const entries = ownEntries(value, cache);
      const first = firstEntryIdentity(cache, identity, entries);
      const children = entries.map((entry) => ({
        entry,
        step: { value: entry.value, path: `${path}${entry.segment}`, location: `${location}${entry.locator}`, identity: first + entry.position },
      }));
      for (const { entry, step: child } of children) {
        for (const match of entry.nameMatches) {
          findings.push({ finding: findingFor(match, child.path, true), identity: child.identity, location: child.location });
        }
      }
      pushReversed(pending, children.map((child) => child.step));
    }
  }
  return findings;
}

/** Every rule's finding in one string leaf, each located inside the leaf's own text when locations are asked for. */
function leafFindings(value: string, step: PayloadStep, cache: ScanCache): LocatedFinding[] {
  const inside = cache.locate ? createTextLocator(value) : undefined;
  return ruleMatches(value).map((match) => ({
    finding: findingFor(match, step.path, false),
    identity: step.identity,
    location: `${step.location}${inside?.(match.match) ?? ""}`,
  }));
}

/** A finding with the structural identity of the value it was made at, which deduplication reads, and its value-free location. */
interface LocatedFinding {
  readonly finding: SecretGuardFinding;
  readonly identity: number;
  readonly location: string;
}

/** JSON insignificant whitespace: space, tab, line feed and carriage return. */
function isJsonBlank(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/**
 * Whether a text is one whole JSON object or array. Only such a text has a
 * structure every reader agrees on; prose around a snippet, a scalar and
 * malformed JSON keep the location of the string that contains them. A parse
 * that fails for any reason, a nesting too deep to parse included, reads as
 * not a document, so locating a match never fails a scan.
 */
function holdsJsonDocument(text: string): boolean {
  let start = 0;
  while (start < text.length && isJsonBlank(text.charCodeAt(start))) start += 1;
  // Validity alone is needed, and the shared check stays linear over many long keys of one length.
  return (text[start] === "{" || text[start] === "[") && parsesAsJson(text);
}

/** The index after the JSON string literal that opens at `start`; the text is valid JSON, so the literal closes. */
function jsonStringEnd(text: string, start: number): number {
  let index = start + 1;
  while (text[index] !== "\"") index += text[index] === "\\" ? 2 : 1;
  return index + 1;
}

/**
 * The location segments of the member or element of a JSON document that
 * holds `offset`: one forward read up to the offset, counting the entries of
 * each open container. A match starts inside a key or a value, so the open
 * containers and their current entries locate it; a match in a member's key
 * and one in its value share the member's location.
 */
function jsonLocationAt(text: string, offset: number): string {
  const open: Array<{ array: boolean; position: number }> = [];
  for (let index = 0; index < offset; ) {
    const character = text[index];
    if (character === "\"") {
      index = jsonStringEnd(text, index);
      continue;
    }
    if (character === "{" || character === "[") open.push({ array: character === "[", position: 0 });
    else if (character === "}" || character === "]") open.pop();
    else if (character === ",") open[open.length - 1]!.position += 1;
    index += 1;
  }
  return open.map(({ array, position }) => (array ? `[${position}]` : `[key ${position}]`)).join("");
}

/** Whether the JSON string literal that opens at `start` is a member's name: a colon follows it. */
function isJsonMemberName(text: string, start: number): boolean {
  let after = jsonStringEnd(text, start);
  while (isJsonBlank(text.charCodeAt(after))) after += 1;
  return text[after] === ":";
}

/**
 * A locator for the matches of one string leaf: the location segments of a
 * match inside the JSON document the string holds, entered with `<json>`, and
 * nothing when the string is not one. A match found in the text an escaped
 * JSON string literal decodes to (see secretMatchDecodedSource) is located at
 * that literal and then, when the decoded text is a document too, inside it.
 * Each text is parsed once, however many rules match it, and only for a leaf
 * that has a finding.
 */
function createTextLocator(leaf: string): (match: SecretRuleMatch) => string {
  const documents = new Map<string, boolean>();
  const locateIn = (text: string, match: SecretRuleMatch): string => {
    let document = documents.get(text);
    if (document === undefined) {
      document = holdsJsonDocument(text);
      documents.set(text, document);
    }
    if (!document) return "";
    const decoded = secretMatchDecodedSource(match);
    // A match revealed only by normalization (an encoded home path) knows its line, not its offset, so it
    // could name a neighbouring member: it keeps the location of the string that holds it. A match that
    // merged such provenance into an exact one is kept there too, which is coarser and never wrong.
    if (decoded === undefined && (match.normalizations?.length ?? 0) > 0) return "";
    const here = `<json>${jsonLocationAt(text, match.index)}`;
    // A member's name that decodes to a document is no value to enter: the finding stays at the member.
    return decoded === undefined || isJsonMemberName(text, match.index) ? here : `${here}${locateIn(decoded.text, decoded.match)}`;
  };
  return (match) => locateIn(leaf, match);
}

/** The identity of the payload root. */
const ROOT_LOCATION = 0;

/**
 * The identity of the first entry under the location `parent`; an entry's own identity
 * is this one plus its position. A location holds one value, whose entries are read once,
 * so both passes of a scan give an entry the same identity and no other entry has it.
 */
function firstEntryIdentity(cache: ScanCache, parent: number, entries: readonly PayloadEntry[]): number {
  let first = cache.locations.get(parent);
  if (first === undefined) {
    first = cache.identities + 1;
    cache.identities += entries.length;
    cache.locations.set(parent, first);
  }
  return first;
}

/**
 * Key-named rules (password_assignment, high_entropy_assignment,
 * credential_key_assignment, npm_auth_token_assignment) need the key and its value together. A text
 * field carries both in its own text, but a structured SDK or MCP payload
 * carries the key only as a property name, so these rules also judge string
 * and number leaves under a property whose name ends with one of their keys.
 */
const KEY_NAMED_RULES = SECRET_RULES.filter(
  (rule): rule is Extract<(typeof SECRET_RULES)[number], { structured: unknown }> => "structured" in rule,
);

/** Credential-key context one key-named rule inherits from ancestor members. */
interface KeyContext {
  /** Some ancestor property name ends with one of the rule's keys. */
  readonly named: boolean;
  /** Some such name is the key word alone (`password`), not a prefixed key (`admin-password`). */
  readonly exact: boolean;
}

/** How a key-named rule judges one string or number leaf; undefined when no credential key names it. */
type LeafJudgment = "lenient" | "compact" | undefined;

const NO_KEY_CONTEXT: readonly KeyContext[] = KEY_NAMED_RULES.map(() => ({ named: false, exact: false }));

/**
 * Per key-named rule, whether its key names only the string directly under it
 * (see SecretStructuredSpelling.scalar): no array element or member below
 * inherits such a key, as its text spelling never walks a container.
 */
const SCALAR_KEY_RULES: readonly boolean[] = KEY_NAMED_RULES.map((rule) => (rule.structured as SecretStructuredSpelling).scalar === true);

/** Word boundaries inside a camelCase or PascalCase name, including the end of an acronym (`HTTP|Token`). */
const CAMEL_BOUNDARY = /(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/gu;

/** A credential key spans at most this many trailing camelCase words (`SecretAccessKey`). */
const CREDENTIAL_SUFFIX_WORDS = 3;

/**
 * Split camelCase and PascalCase words with `_`, so `accessToken`,
 * `clientSecret` and `HTTPToken` read like `access_token`, `client_secret` and
 * `HTTP_token`; snake, kebab and CONSTANT_CASE names are unchanged.
 */
function keyWords(name: string): string {
  return name.replace(CAMEL_BOUNDARY, "_");
}

/**
 * The spellings a property name is read in: as written, fully split, and with
 * only a prefix split before each of the last few word boundaries, so a
 * compound key the rules read unsplit survives a camelCase prefix
 * (`dbPassPhrase` reads as `db_PassPhrase`, `clientAPIkey` as `client_APIkey`).
 * The number of spellings is bounded, so reading a name stays linear.
 */
function nameSpellings(name: string): string[] {
  const boundaries = [...name.matchAll(CAMEL_BOUNDARY)].map((match) => match.index);
  const suffixSplits = boundaries.slice(-CREDENTIAL_SUFFIX_WORDS)
    .map((boundary) => `${keyWords(name.slice(0, boundary))}_${name.slice(boundary)}`);
  return [...new Set([name, keyWords(name), ...suffixSplits])];
}

const NO_KEY_SHAPES: ReadonlyArray<undefined> = KEY_NAMED_RULES.map(() => undefined);

/**
 * Each key-named rule's reading of one property name: the strongest shape any
 * of its spellings reads as, so splitting never loses a key the name already
 * spells (`passPhrase`, `APIkey`).
 */
function memberKeyShapes(name: string): ReadonlyArray<"exact" | "prefixed" | undefined> {
  if (!mayNameCredential(name)) return NO_KEY_SHAPES;
  const spellings = nameSpellings(name);
  return KEY_NAMED_RULES.map((rule) => {
    const shapes = spellings.map((spelling) => structuredKeyShape(rule, spelling));
    if (shapes.includes("exact")) return "exact";
    return shapes.includes("prefixed") ? "prefixed" : undefined;
  });
}

/** One payload value waiting in the member walk, with the key context it inherits. */
interface MemberStep extends PayloadStep {
  /** Credential-key context of the value's ancestors, per key-named rule. */
  contexts: readonly KeyContext[];
  /** How each key-named rule judges the value when it is a string or number. */
  judgments: readonly LeafJudgment[];
  /** The value's own property name is a JSON Schema numeric bound (`maximum`), so a number there is not judged. */
  bound: boolean;
}

const NO_JUDGMENTS: readonly LeafJudgment[] = KEY_NAMED_RULES.map(() => undefined);

/** The child steps of an array or object, with the key context each child inherits. */
function memberChildSteps(value: object, { path, location, identity, contexts }: MemberStep, cache: ScanCache): MemberStep[] {
  const entries = ownEntries(value, cache);
  const first = firstEntryIdentity(cache, identity, entries);
  if (Array.isArray(value)) {
    const judgments = contexts.map(({ named, exact }): LeafJudgment => (exact ? "lenient" : named ? "compact" : undefined));
    return entries.map((entry) => ({
      value: entry.value, path: `${path}${entry.segment}`, location: `${location}${entry.locator}`, identity: first + entry.position, contexts, judgments, bound: false,
    }));
  }
  return entries.map((entry) => {
    const { name, value: child, segment } = entry;
    const shapes = memberKeyShapes(name);
    return {
      value: child,
      path: `${path}${segment}`,
      location: `${location}${entry.locator}`,
      identity: first + entry.position,
      bound: isNumericMetadataKey(name),
      contexts: contexts.map((context, index) => (SCALAR_KEY_RULES[index] ? context : {
        named: context.named || shapes[index] !== undefined,
        exact: context.exact || shapes[index] === "exact",
      })),
      judgments: shapes.map((shape, index): LeafJudgment => {
        if (shape === "exact") return "lenient";
        return shape === "prefixed" || contexts[index]!.named ? "compact" : undefined;
      }),
    };
  });
}

/** A leaf the member pass judges: a string, or a number or bigint judged as its JSON digits (GH-1802). */
function isJudgedScalar(value: unknown): value is string | number | bigint {
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint";
}

/**
 * Judge credential-named payload members the way the structured pass judges
 * their JSON spelling `{"<name>": <value>}`, one string or number leaf at a
 * time (a number as its bare JSON digits, a bigint as its digits). In that
 * pass a quoted value is judged leniently under an exact key and compactly
 * (whitespace-free) under a prefixed key; inside a container, an array element
 * takes its key's judgment and an object member's value is always compact, and
 * every credential key above a value applies. So a leaf is judged leniently
 * when its own exact key names it, or when it is an array element under some
 * exact key; otherwise compactly when any credential key names it or an
 * ancestor. Each leaf is judged once per rule with the rule's own value judge,
 * so the pass is linear, never serializes or converts a value, and keeps its
 * own stack so payload depth is unbounded.
 */
function scanPayloadMembers(payload: unknown, cache: ScanCache): LocatedFinding[] {
  const findings: LocatedFinding[] = [];
  // The string pass read every property name, and only a name makes a member judged.
  if (!cache.namesCredential) return findings;
  // Revisit a shared object only under a context it has not been judged in;
  // each rule has three context states, so an object is visited a bounded
  // number of times and cycles terminate.
  const visited = new WeakMap<object, Set<string>>();
  const pending: MemberStep[] = [{ value: payload, path: "$", location: "$", identity: ROOT_LOCATION, contexts: NO_KEY_CONTEXT, judgments: NO_JUDGMENTS, bound: false }];
  for (let step = pending.pop(); step !== undefined; step = pending.pop()) {
    const { value, path, location, identity, contexts, judgments } = step;
    if (isJudgedScalar(value)) {
      if (step.bound && typeof value !== "string") continue;
      judgments.forEach((judgment, index) => {
        const rule = KEY_NAMED_RULES[index]!;
        if (judgment === undefined) return;
        let accepted: boolean;
        try {
          accepted = acceptsStructuredValue(rule, value, judgment === "compact");
        } catch (error) {
          judgeTooLarge(error);
          findings.push({ finding: { rule: rule.mutationRule, path, normalization_incomplete: true }, identity, location });
          return;
        }
        if (accepted) findings.push({ finding: { rule: rule.mutationRule, path }, identity, location });
      });
      continue;
    }
    if (typeof value !== "object" || value === null) continue;
    const signature = contexts.map(({ named, exact }) => (exact ? "e" : named ? "n" : "-")).join("");
    const signatures = visited.get(value) ?? new Set<string>();
    if (signatures.has(signature)) continue;
    visited.set(value, signatures.add(signature));
    pushReversed(pending, memberChildSteps(value, step, cache));
  }
  return findings;
}

/**
 * Detect credential-shaped string leaves, property names and credential-named
 * members without returning matched values: a flagged property name appears
 * in a path only as its positional placeholder. With `locations`, each
 * finding also carries a value-free {@link SecretGuardFinding.location}; the
 * findings, their order and every other field are the same either way.
 */
export function scanMutationSecrets(payload: unknown, options: ScanMutationSecretsOptions = {}): SecretGuardFinding[] {
  const reported = new Map<string, SecretGuardFinding>();
  const locate = options.locations === true;
  const cache: ScanCache = { entries: new WeakMap(), names: new Map(), locations: new Map(), identities: 0, namesCredential: false, locate };
  const findings: SecretGuardFinding[] = [];
  for (const { finding, identity, location } of [...scanStringLeaves(payload, cache), ...scanPayloadMembers(payload, cache)]) {
    const key = `${finding.rule}\u0000${identity}\u0000${finding.property_name === true}`;
    const retained = reported.get(key);
    if (retained === undefined) {
      if (locate) finding.location = location;
      reported.set(key, finding);
      findings.push(finding);
    } else if (finding.normalization_incomplete) {
      // A duplicate keeps its review flag: inspection that did not complete anywhere needs review.
      retained.normalization_incomplete = true;
    }
  }
  return findings;
}

/** Error code of a mutation the secret guard blocked, as the reader matches it; the refusal spells the literal for the error-code catalog. */
const SECRET_GUARD_BLOCKED_CODE = "mutation_secret_guard_blocked";

/** Findings a blocked mutation names; the rest are counted. */
const BLOCKED_FINDINGS_LIMIT = 16;

/**
 * Compact JSON bytes the named findings may take together, so the diagnostics
 * stay well inside the error-details ceiling and a rendered refusal keeps its
 * recovery guidance. A location is as long as its payload is deep, so the
 * bound is on bytes as well as on count.
 */
const BLOCKED_FINDINGS_BYTES = 1536;

/**
 * The value-free projection of the findings that block a mutation: each
 * finding without its `path`, in scan order, until the next one would exceed
 * the count or byte bound. Every projected field is ASCII (rule ids, location
 * segments, normalization kinds), so a string's length is its byte size.
 */
function blockedDetails(located: readonly SecretGuardFinding[]): SecretGuardBlockedDetails {
  const findings: SecretGuardBlockedFinding[] = [];
  let bytes = 0;
  for (const { path: _path, ...finding } of located.slice(0, BLOCKED_FINDINGS_LIMIT)) {
    bytes += JSON.stringify(finding).length + 1;
    if (bytes > BLOCKED_FINDINGS_BYTES) break;
    findings.push(finding as SecretGuardBlockedFinding);
  }
  return { finding_count: located.length, findings, findings_omitted: located.length - findings.length };
}

/** Whether a value is a non-negative integer, as a count is. */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Most findings a decoded error is read for: far above what any host writes, so a later host may raise its own limit. */
const BLOCKED_FINDINGS_READ_LIMIT = 256;

/** Every rule id a finding may name. */
const SECRET_GUARD_RULE_IDS: ReadonlySet<string> = new Set(SECRET_RULES.map((rule) => rule.mutationRule));
/** Every transformation a finding's provenance may name. */
const NORMALIZATION_KINDS: ReadonlySet<string> = new Set<SecretNormalizationKind>(["percent_decode", "json_unescape", "unicode_fold"]);

/** Whether a decoded flag is absent or the one value it may take. */
function isFlag(value: unknown): value is true | undefined {
  return value === undefined || value === true;
}

/**
 * One decoded finding rebuilt from its published fields alone, or undefined
 * when any of them is not of the published shape: a known rule id, a location
 * this SDK writes, and provenance flags from their closed sets. Any other
 * field the decoded object carries (a path, a name, a value) is left behind.
 */
function readBlockedFinding(value: unknown): SecretGuardBlockedFinding | undefined {
  const [rule, location, propertyName, normalizations, incomplete] = membersOf(value, ["rule", "location", "property_name", "normalizations", "normalization_incomplete"]);
  if (typeof rule !== "string" || !SECRET_GUARD_RULE_IDS.has(rule)) return undefined;
  if (typeof location !== "string" || parseSecretGuardLocation(location) === undefined) return undefined;
  if (!isFlag(propertyName) || !isFlag(incomplete)) return undefined;
  const kinds = normalizations === undefined ? undefined : readNormalizationKinds(normalizations);
  if (kinds === null) return undefined;
  return {
    rule: rule as SecretGuardRule,
    ...(propertyName ? { property_name: true as const } : {}),
    ...(kinds ? { normalizations: kinds } : {}),
    ...(incomplete ? { normalization_incomplete: true as const } : {}),
    location,
  };
}

/**
 * The entries of a decoded list, each read exactly once into a fresh list, or
 * undefined when the value is no list or one of its positions holds no plain
 * value (a hole or an accessor), or it is longer than `limit`. What is
 * validated is then what is returned, whatever the list's own iterator or
 * getters would answer on a second read.
 */
function listEntries(value: unknown, limit: number): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  // The length is read once as the list's own plain value, so nothing can answer it differently at the next
  // comparison, and a list longer than any published one is refused before a single entry is read.
  const length: unknown = Object.getOwnPropertyDescriptor(value, "length")!.value;
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0 || length > limit) return undefined;
  const entries: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const entry = Object.getOwnPropertyDescriptor(value, index);
    if (entry === undefined || !("value" in entry)) return undefined;
    entries.push(entry.value);
  }
  return entries;
}

/** A decoded provenance list copied when every entry is a known transformation, else null. */
function readNormalizationKinds(value: unknown): SecretNormalizationKind[] | null {
  const kinds = listEntries(value, NORMALIZATION_KINDS.size);
  if (kinds === undefined || !kinds.every((kind) => typeof kind === "string" && NORMALIZATION_KINDS.has(kind))) return null;
  return kinds as SecretNormalizationKind[];
}

/**
 * Rebuild {@link SecretGuardBlockedDetails} from a decoded value, keeping only
 * what the published shape allows: counts that add up, and findings that each
 * pass {@link readBlockedFinding}. Undefined for any other value. The result
 * holds rule ids, positional locations, flags and counts only, so it is safe
 * to print wherever the value came from.
 */
function readSecretGuardBlockedDetails(value: unknown): SecretGuardBlockedDetails | undefined {
  const [count, decoded, omitted] = membersOf(value, ["finding_count", "findings", "findings_omitted"]);
  const listed = listEntries(decoded, BLOCKED_FINDINGS_READ_LIMIT);
  // The counts are settled against the list's length before any finding is rebuilt.
  if (!isCount(count) || !isCount(omitted) || listed === undefined || listed.length + omitted !== count) return undefined;
  const findings: SecretGuardBlockedFinding[] = [];
  for (const entry of listed) {
    const finding = readBlockedFinding(entry);
    if (finding === undefined) return undefined;
    findings.push(finding);
  }
  return { finding_count: count, findings, findings_omitted: omitted };
}

/**
 * A decoded record's own property, read once: never one it inherits, and
 * never one of a list. That is what the record's JSON text holds, so a value
 * reads the same before and after it is written and parsed again.
 */
function memberOf(value: unknown, key: string): unknown {
  return ownMember(value, key)?.value;
}

/**
 * One snapshot of a record's own enumerable property: whether it is there
 * and what it holds, from a single lookup, so no value can answer the two
 * differently. JSON text carries a record's enumerable properties only, so a
 * hidden one is not there. An accessor's getter is invoked once, as the
 * function it is; an accessor without a getter holds nothing.
 */
function ownMember(value: unknown, key: string): { value: unknown } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor?.enumerable !== true) return undefined;
  if ("value" in descriptor) return { value: descriptor.value as unknown };
  return { value: descriptor.get === undefined ? undefined : (Reflect.apply(descriptor.get, value, []) as unknown) };
}

/** A decoded record's own properties of these names, each read once ({@link memberOf}). */
function membersOf(value: unknown, keys: readonly string[]): unknown[] {
  return keys.map((key) => memberOf(value, key));
}

/**
 * The context MCP structured content holds under `details`, beside its own
 * numeric exit `code`, with the context's code. The exit code is a finite
 * number, as JSON text can hold one. The context is another object than the
 * content, so no value is read as both.
 */
function structuredContext(content: unknown, code: unknown): { code: unknown; context: unknown } | undefined {
  if (!Number.isFinite(code)) return undefined;
  const context = memberOf(content, "details");
  return context === content ? undefined : { code: memberOf(context, "code"), context };
}

/**
 * The one error context a value carries and its code, read exactly once,
 * chosen by the value's own shape before anything else is read. Only a
 * record's own properties are read, never inherited ones. A value that
 * carries `isError`, whatever it says, is an MCP result: it is read
 * only when it is an error, and then only through its structured content,
 * whatever else it holds. A thrown error holds the context as `context`.
 * MCP structured content holds the context under `details` beside a numeric
 * exit `code`. The CLI's refusal is the context itself and is told by its
 * string `code`, which is then authoritative: producer details that repeat
 * the blocked code under another refusal are never read as a context. The
 * context's details are left unread, so a value with another code is never
 * asked for them.
 */
function blockedErrorContext(error: unknown): { code: unknown; context: unknown } | undefined {
  const marker = ownMember(error, "isError");
  if (marker !== undefined) {
    if (marker.value !== true) return undefined;
    const content = memberOf(error, "structuredContent");
    return structuredContext(content, memberOf(content, "code"));
  }
  const thrown = memberOf(error, "context");
  if (thrown !== undefined) return { code: memberOf(thrown, "code"), context: thrown };
  const code = memberOf(error, "code");
  return typeof code === "string" ? { code, context: error } : structuredContext(error, code);
}

/**
 * Read the value-free findings a `mutation_secret_guard_blocked` error
 * carries, so a command adapter can report each finding's rule and location
 * without parsing the message or repeating a property name (GH-1816). Accepts
 * the thrown error (or one decoded from JSON with its `context`), the CLI's
 * parsed `--json` refusal, which holds `code` and `details` at its top level,
 * and an MCP error result or its `structuredContent`, which holds that
 * context under `details`. The findings are rebuilt from their published
 * fields ({@link readSecretGuardBlockedDetails}), so nothing else a decoded
 * error carries is returned. Undefined for any other error, when the
 * diagnostics are absent (an error from an older host) or not of the
 * published shape, and when the value throws while it is read. Never throws.
 */
export function readSecretGuardBlockedFindings(error: unknown): SecretGuardBlockedDetails | undefined {
  try {
    const found = blockedErrorContext(error);
    if (found?.code !== SECRET_GUARD_BLOCKED_CODE) return undefined;
    return readSecretGuardBlockedDetails(memberOf(memberOf(found.context, "details"), "secret_guard"));
  } catch {
    // The reader runs where an error is being handled: a value that throws while it is inspected is no
    // diagnostic, and must not replace the error the caller is handling.
    return undefined;
  }
}

/**
 * One segment of a location after its root: a positional member, an array
 * index or a JSON document. A document that is entered is an object or an
 * array, so the step behind `<json>` is never another `<json>`.
 */
const LOCATION_SEGMENT = /\[key (0|[1-9]\d*)\]|\[(0|[1-9]\d*)\]|<json>(?!<json>)/y;

/**
 * The steps of a {@link SecretGuardLocation}, from the payload root to the
 * match; an empty list is the payload itself. Undefined when the text is not
 * a location this SDK writes.
 */
export function parseSecretGuardLocation(location: SecretGuardLocation): SecretGuardLocationStep[] | undefined {
  if (typeof location !== "string" || location[0] !== "$") return undefined;
  const steps: SecretGuardLocationStep[] = [];
  // Every parse owns its cursor.
  const segment = new RegExp(LOCATION_SEGMENT);
  for (let index = 1; index < location.length; index = segment.lastIndex) {
    segment.lastIndex = index;
    const match = segment.exec(location);
    if (match === null) return undefined;
    const written = match[1] ?? match[2];
    // A position a number cannot hold exactly would name another member.
    if (written !== undefined && !Number.isSafeInteger(Number(written))) return undefined;
    // An index past the last a list can have names no element, and the scan never writes one.
    if (match[2] !== undefined && Number(match[2]) > MAX_ARRAY_INDEX) return undefined;
    if (match[1] !== undefined) steps.push({ kind: "member", position: Number(match[1]) });
    else if (match[2] !== undefined) steps.push({ kind: "element", index: Number(match[2]) });
    else steps.push({ kind: "json" });
  }
  return steps;
}

/**
 * Enforce shared provenance and secret policy before a mutation is dispatched.
 * Detector failures are fail-open and surface a stable advisory. A blocked
 * mutation's error carries its findings as value-free diagnostics; see
 * {@link readSecretGuardBlockedFindings}.
 */
export function evaluateMutationGuard(
  options: EvaluateMutationGuardOptions,
): MutationGuardResult {
  const author = options.author.trim() || "unknown";
  if (
    options.settings.require_attributed_author &&
    author.toLowerCase() === "unknown"
  ) {
    throw new PmCliError(
      "Mutation author is required by workspace policy.",
      EXIT_CODE.USAGE,
      {
        code: "mutation_author_required",
        required:
          "Pass --author <id>, set PM_AUTHOR, or configure author_default.",
        nextSteps: [
          "Retry with --author <stable-agent-id>.",
          "Set PM_AUTHOR for this agent session.",
        ],
      },
    );
  }
  if (options.settings.secret_guard === "off") {
    return {
      author,
      findings: [],
      warnings: [],
      override_applied: false,
    };
  }
  let located: SecretGuardFinding[];
  try {
    // One scan serves both the returned findings and a refusal's value-free projection.
    located = scanMutationSecrets(options.payload, { locations: true });
  } catch {
    return {
      author,
      findings: [],
      warnings: ["secret_guard_scan_failed_open"],
      override_applied: false,
    };
  }
  // Without `locations` the returned findings keep the shape they always had.
  const findings = options.locations === true ? located : located.map(({ location: _location, ...finding }) => finding);
  if (findings.length === 0) {
    return {
      author,
      findings,
      warnings: [],
      override_applied: false,
    };
  }
  const ruleSummary = [...new Set(findings.map((finding) => finding.rule))]
    .sort()
    .join(",");
  if (options.settings.secret_guard === "block" && options.force !== true) {
    throw new PmCliError(
      `Mutation blocked by secret guard (${ruleSummary}). No detected value was logged.`,
      EXIT_CODE.CONFLICT,
      {
        code: "mutation_secret_guard_blocked",
        required:
          "Remove the credential-shaped content or retry with --force after explicit review.",
        nextSteps: [
          "Replace the value with a secret-manager reference.",
          "Use pm history-redact if equivalent content already entered history.",
        ],
        recovery: {
          recovery_mode: "compact",
          attempted_command: "pm <mutation> [REDACTED]",
          normalized_args: ["[REDACTED]"],
          suggested_retry:
            "Remove credential-shaped content, then retry the mutation.",
        },
        // Rule ids and value-free locations only: the host renders them, and no path or value rides along (GH-1816).
        details: { secret_guard: blockedDetails(located) as unknown as PmCliErrorDetailValue },
      },
    );
  }
  return {
    author,
    findings,
    warnings: [
      `secret_guard_detected:${findings.length}:rules=${ruleSummary}`,
      ...(options.settings.secret_guard === "block" && options.force === true
        ? ["secret_guard_force_override"]
        : []),
    ],
    override_applied:
      options.settings.secret_guard === "block" && options.force === true,
  };
}

/**
 * Category of every detector this SDK ships, keyed by rule (pm-gh1749). Read
 * it to group or label findings; to decide them, prefer
 * {@link decideSecretGuardFinding}, which also handles a rule this SDK does
 * not know yet.
 */
export const SECRET_GUARD_RULE_CATEGORIES: Readonly<Record<SecretGuardRule, SecretGuardRuleCategory>> =
  Object.freeze(
    Object.fromEntries(SECRET_RULES.map((rule) => [rule.mutationRule, rule.category])) as Record<
      SecretGuardRule,
      SecretGuardRuleCategory
    >,
  );

/**
 * Return the category of a detector, or `undefined` for a rule this SDK does
 * not ship, such as one reported by a newer host.
 */
export function secretGuardRuleCategory(rule: string): SecretGuardRuleCategory | undefined {
  return Object.hasOwn(SECRET_GUARD_RULE_CATEGORIES, rule)
    ? SECRET_GUARD_RULE_CATEGORIES[rule as SecretGuardRule]
    : undefined;
}

/**
 * One decision for every secret-guard finding, so adding a detector never
 * breaks a typed consumer (pm-gh1749). The most specific entry wins: a
 * decision under `rules`, then one under `categories` for the rule's
 * category, then `default`. A rule added later, or one this SDK does not know,
 * takes its defined own `rules` entry if it has one, and otherwise its
 * category's decision or the default. An entry whose value is `undefined`
 * counts as absent; a `rules` entry may name a rule this SDK does not ship
 * yet, and keys that name no category are ignored, so a policy written for a
 * newer SDK still applies.
 */
export interface SecretGuardPolicy<Decision> {
  /**
   * Decision for a finding that no category or rule entry decides; never
   * `undefined`, even when `Decision` allows it, while `null` stays allowed.
   */
  default: Decision & (NonNullable<Decision> | null);
  /** Decisions for whole detector families; an `undefined` entry counts as absent. */
  categories?: { [Category in SecretGuardRuleCategory]?: Decision | undefined };
  /**
   * Decisions for single detectors, overriding their category's decision; an
   * `undefined` entry counts as absent. Any rule name may appear, including
   * one this SDK does not ship, so a policy can already decide a detector a
   * newer host reports; every entry is therefore typed as a decision.
   */
  rules?: { [Rule in SecretGuardRule]?: Decision | undefined } & { readonly [rule: string]: Decision | undefined };
}

/**
 * The decisions an optional `rules` map holds under the string and numeric
 * keys a rule name can look up, without the `undefined` of an absent entry; a
 * symbol-keyed entry is never read.
 */
type PolicyEntryDecisions<Entries> = Entries extends object
  ? OpaqueEntries<Entries> extends true
    ? unknown
    : Exclude<ExplicitEntries<Entries>[keyof ExplicitEntries<Entries>] | PatternEntries<Entries>[keyof PatternEntries<Entries>], undefined>
  : never;

/**
 * A map type's index-signature entries (`string`, `number` or template-literal
 * patterns), kept apart from its named entries: a merged type such as
 * `Record<string, string> & { private_ip: false }` reports only the index
 * signature through `keyof`, and indexing it by a name intersects both value
 * types, so each kind of key is read on its own. Symbol keys are never read.
 */
type PatternEntries<Entries> = {
  [Key in keyof Entries as Key extends symbol ? never : Record<never, never> extends Record<Key, 1> ? Key : never]: Entries[Key];
};

/** A map type's named (literal-key) entries; see {@link PatternEntries}. */
type ExplicitEntries<Entries> = {
  [Key in keyof Entries as Key extends symbol ? never : Record<never, never> extends Record<Key, 1> ? never : Key]: Entries[Key];
};

/**
 * Whether a map type names no keys (`object`, `{}` or a memberless
 * interface). Any value with entries is assignable to such a type, so any
 * decision may sit in it at runtime, and its decisions are then `unknown`.
 */
type OpaqueEntries<Entries> = [keyof Entries] extends [never] ? true : false;

/**
 * The decisions a `categories` map holds under each stable category, which is
 * all the helper reads. Each category is looked up as a key, so an index
 * signature that covers one counts, while a key naming no category does not.
 */
type PolicyCategoryDecisions<Entries> = Entries extends object
  ? OpaqueEntries<Entries> extends true
    ? unknown
    : Exclude<
        {
          [Category in SecretGuardRuleCategory]:
            | (Category extends keyof ExplicitEntries<Entries> ? ExplicitEntries<Entries>[Category] : never)
            | (Category extends keyof PatternEntries<Entries> ? PatternEntries<Entries>[Category] : never);
        }[SecretGuardRuleCategory],
        undefined
      >
  : never;

/** A policy's own `categories` or `rules` map type, or `never` when the policy type has none. */
type PolicyEntries<Policy, Field extends "categories" | "rules"> = Field extends keyof Policy ? NonNullable<Policy[Field]> : never;

/**
 * Every decision a policy type can return: its default and each category and
 * rule entry. For a `SecretGuardPolicy<D>` this is `D` without `undefined`;
 * for a policy declared with `satisfies`, or written inline, it is the union of
 * the decisions it names, even when they mix kinds such as `true | "allow"`.
 * A union of policy types yields every member's decisions. A `categories` key
 * that names no stable category is ignored, as the helper ignores it; every
 * `rules` key counts, since any rule name may be decided.
 */
export type SecretGuardPolicyDecision<Policy> = Policy extends unknown
  ? // Distributed per member, so a key only one member declares still counts.
    | (Policy extends { readonly default: infer Default } ? Default : never)
    | PolicyCategoryDecisions<PolicyEntries<Policy, "categories">>
    | PolicyEntryDecisions<PolicyEntries<Policy, "rules">>
  : never;

function ownPolicyEntry<Decision>(
  entries: Partial<Record<string, Decision>> | undefined,
  key: string | undefined,
): Decision | undefined {
  return entries !== undefined && key !== undefined && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

/** The own keys of `Object.prototype`, which every realm's copy carries and no more. */
const OBJECT_PROTOTYPE_KEYS: ReadonlySet<PropertyKey> = new Set(Reflect.ownKeys(Object.prototype));

/**
 * Whether a null-prototype object is another realm's `Object.prototype`: it
 * carries exactly `Object.prototype`'s own keys, and its `constructor` is a
 * function whose own `prototype` is that object. Both are read as data
 * descriptors, so no getter runs.
 */
function isForeignObjectPrototype(prototype: object): boolean {
  const keys = Reflect.ownKeys(prototype);
  if (keys.length !== OBJECT_PROTOTYPE_KEYS.size) return false;
  if (!keys.every((key) => OBJECT_PROTOTYPE_KEYS.has(key))) return false;
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
  return typeof constructor === "function" && Object.getOwnPropertyDescriptor(constructor, "prototype")?.value === prototype;
}

/**
 * Whether a value is a plain property map: its prototype is `null`, this
 * realm's `Object.prototype`, another realm's (see
 * {@link isForeignObjectPrototype}), or an empty null-prototype object. Any
 * other object (an array, `Map`, `Set`, `URLSearchParams`, a class instance,
 * or a map inheriting from a dictionary with entries) may hold entries an
 * own-property lookup never finds, so it is never read as overrides. The
 * prototype decides, so a `Symbol.toStringTag` changes nothing.
 */
function isPlainPropertyMap(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype === null || prototype === Object.prototype) return true;
  if (Object.getPrototypeOf(prototype) !== null) return false;
  // An empty null-prototype parent holds nothing a lookup could drop.
  return Reflect.ownKeys(prototype).length === 0 || isForeignObjectPrototype(prototype);
}

/**
 * Read an own `categories` or `rules` map of a policy, refusing one that is
 * not a plain property map, so a configured decision is never silently
 * ignored.
 */
function ownPolicyEntries<Decision>(policy: object, field: "categories" | "rules"): Partial<Record<string, Decision>> | undefined {
  const entries: unknown = Object.hasOwn(policy, field) ? (policy as Record<string, unknown>)[field] : undefined;
  if (entries !== undefined && (typeof entries !== "object" || entries === null || !isPlainPropertyMap(entries))) {
    throw new TypeError(`Secret guard policy ${field} must be an object keyed by ${field === "rules" ? "rule" : "category"}.`);
  }
  return entries as Partial<Record<string, Decision>> | undefined;
}

/**
 * Decide one finding under a {@link SecretGuardPolicy}. The finding needs only
 * its `rule`, so a finding decoded from JSON is accepted as well. Only the
 * policy's own `default`, `categories` and `rules` are read, never inherited
 * ones.
 *
 * A policy typed as `SecretGuardPolicy<D>`, including one in a generic
 * wrapper, returns `D` without `undefined`.
 *
 * @throws {TypeError} When the policy is not an object, has no `default`
 * decision, or holds `categories` or `rules` that are not plain objects (an
 * array, `Map`, `URLSearchParams` or class instance is refused), or when the
 * finding has no string `rule`.
 */
export function decideSecretGuardFinding<Decision>(
  policy: SecretGuardPolicy<Decision>,
  finding: { readonly rule: string },
): Exclude<Decision, undefined>;
/**
 * Decide one finding under any other policy shape: the policy's own type is
 * inferred, so the result is every decision it can hold
 * ({@link SecretGuardPolicyDecision}), even when they mix kinds, as for an
 * inline policy, one declared with `satisfies`, or a union of policy types.
 * A wrapper generic over the policy type itself passes it explicitly
 * (`decideSecretGuardFinding<P>(policy, finding)`) to get
 * `SecretGuardPolicyDecision<P>`. A `rules` map may be any plain object type,
 * including a named interface without an index signature, but not an
 * iterable container such as a `Map` or an array.
 *
 * @throws {TypeError} As for the overload above.
 */
export function decideSecretGuardFinding<
  Policy extends Omit<SecretGuardPolicy<unknown>, "rules"> & { readonly rules?: object & { readonly [Symbol.iterator]?: never } },
>(
  policy: Policy,
  finding: { readonly rule: string },
): SecretGuardPolicyDecision<Policy>;
/** Implementation shared by both overloads: rule entry, then category entry, then default. */
export function decideSecretGuardFinding(
  policy: SecretGuardPolicy<unknown>,
  finding: { readonly rule: string },
): unknown {
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    throw new TypeError("Secret guard policy must be an object with a default decision.");
  }
  // Each field is read once, so the value validated is the value used.
  const fallback: unknown = Object.hasOwn(policy, "default") ? policy.default : undefined;
  if (fallback === undefined) {
    throw new TypeError("Secret guard policy requires a default decision.");
  }
  const categories = ownPolicyEntries<unknown>(policy, "categories");
  const rules = ownPolicyEntries<unknown>(policy, "rules");
  const rule: unknown = typeof finding === "object" && finding !== null ? finding.rule : undefined;
  if (typeof rule !== "string") {
    throw new TypeError("Secret guard finding must have a string rule.");
  }
  const ruleDecision = ownPolicyEntry(rules, rule);
  if (ruleDecision !== undefined) return ruleDecision;
  const categoryDecision = ownPolicyEntry(categories, secretGuardRuleCategory(rule));
  return categoryDecision === undefined ? fallback : categoryDecision;
}

/** Identify native actions that can persist tracker or workspace state. */
export function isMutationAction(action: string): boolean {
  return MUTATION_ACTION_CONTRACTS_BY_NAME.has(action.trim().toLowerCase());
}

/** Return the canonical, stable native mutation-action inventory. */
export function listMutationActions(): string[] {
  return [...MUTATION_ACTION_CONTRACTS_BY_NAME.keys()].sort((left, right) =>
    left.localeCompare(right),
  );
}

/** Resolve the history contract for one native mutation action. */
export function getMutationActionContract(
  action: string,
): MutationActionContract | undefined {
  return MUTATION_ACTION_CONTRACTS_BY_NAME.get(action.trim().toLowerCase());
}
