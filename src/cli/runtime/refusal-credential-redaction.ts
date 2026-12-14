/**
 * @module cli/runtime/refusal-credential-redaction
 * Removes URL credentials from every representation a CLI refusal prints on
 * stdout or stderr (pm-nhauur). Recovery builders receive the invocation with
 * each token already redacted, so anything they derive from it (lower-cased,
 * truncated, re-quoted or wrapped) is safe by construction. What a producer
 * echoed from the raw invocation is removed from the guidance itself, the one
 * object every JSON and text refusal is rendered from, and every executable
 * retry is withheld there when the invocation carried credentials.
 */
import {
  URL_CREDENTIAL_PLACEHOLDER,
  invocationCarriesUrlCredentials,
  redactUrlCredentialsInText,
  redactUrlCredentialsInToken,
} from "../../sdk/command-line.js";
import {
  PM_CLI_ERROR_DETAIL_CLOSED_VALUES_BY_CODE,
  PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS,
  PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS_BY_CODE,
  STORED_ITEM_DETAILS_MAX_BYTES,
  STORED_ITEM_REFUSAL_CODES,
  storedItemDetailsBytes,
} from "../../sdk/errors.js";

/** Context and envelope fields holding one argv token per entry. */
const ARGV_TOKEN_FIELDS: ReadonlySet<string> = new Set([
  "normalized_args",
  "suggested_retry_args",
  "provided_fields",
  "parsed_positionals",
  "normalizedInvocationArgs",
  "providedOptionFlags",
  "suggestedRetryArgs",
]);

/**
 * Contract fields the CLI itself fills from a closed vocabulary. They never
 * echo caller input, and a secret's fragments must not rewrite them: a
 * client dispatches on `code` (Greptile review on PR #1701).
 */
const FIXED_CONTRACT_FIELDS: ReadonlySet<string> = new Set([
  "code",
  "original_code",
  "type",
  "recovery_mode",
  "option_scope",
  "diagnostic_class",
]);

/** Final guidance step whenever an invocation's URL credentials were removed. */
export const RESTORE_CREDENTIALS_STEP =
  `URL credentials in this invocation were replaced with ${URL_CREDENTIAL_PLACEHOLDER}; restore them before replaying any command shown here.`;

/**
 * The step that replaces {@link RESTORE_CREDENTIALS_STEP} when the refusal
 * rejects the URL credentials in `source`: restoring those would reproduce
 * the refusal byte for byte, while any other redacted credential in the
 * invocation still has to be restored (GH-1757). It carries the correction
 * itself, so a bounded rendering that keeps only the first step stays actionable.
 */
export function rejectedCredentialsStep(source: string): string {
  return `URL credentials in this invocation were replaced with ${URL_CREDENTIAL_PLACEHOLDER}. Those in ${source} caused this refusal, so do not restore them: give ${source} a value without URL credentials, and restore any other redacted credentials before replaying.`;
}

/** Redact each token, so builders derive guidance only from credential-free arguments. */
export function redactRefusalArgv(argv: readonly string[]): string[] {
  return argv.map(redactUrlCredentialsInToken);
}

interface RedactionPass {
  /**
   * Shared or cyclic references map to one redacted copy for each place they
   * are read from, so no alias keeps the raw value and none is redacted by
   * another place's rules: one object under `details.secret_guard` and under
   * another key keeps its contract names in the first copy only.
   */
  copies: Map<object, RedactedCopy[]>;
  changed: boolean;
  /**
   * Whether anything outside the producer's `details` changed. A change
   * confined to that stored evidence alters no command, so with no
   * credential in the invocation nothing needs restoring.
   */
  changedOutsideDetails: boolean;
  /**
   * Host constants of the guidance being redacted, left intact wherever they
   * appear: this module's own credential steps, never repeated.
   */
  ownTexts: ReadonlySet<string>;
  /**
   * The guidance object itself and its code's fixed title, which is kept only
   * as that object's own `title`: an argument or a producer value that equals
   * it is caller text and is redacted as such (Codex review round 53 on PR
   * #1848).
   */
  titled?: { readonly guidance: object; readonly title: string };
  /** The contract members of the guidance's `details`, for its code ({@link rootContractFor}). */
  root: RootContract;
}

/**
 * The members of `details` whose own field names are published contract
 * names (GH-1816), as sets. Under `details.secret_guard` a client reads
 * `findings[n].location` by name, so a secret that spells `location`, or
 * part of `secret_guard`, must not rename those fields. Only the names are
 * kept: they are constants from a frozen table, while every value under them
 * is redacted like any other producer text, whoever produced it.
 */
const DETAIL_CONTRACT_FIELDS: RootContract = contractMembers(PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS);

/** The contract members of a `details` dictionary, each with the field names under it. */
type RootContract = ReadonlyMap<string, ReadonlySet<string>>;

/** A frozen contract table as members and field-name sets. */
function contractMembers(table: Readonly<Record<string, readonly string[]>>): Map<string, ReadonlySet<string>> {
  return new Map(Object.entries(table).map(([member, fields]) => [member, new Set(fields)]));
}

/**
 * The closed vocabulary of each code's contract fields, keyed by the field-name
 * set of the member they lie under, which is built once per code, so a value
 * is kept only at that code's own place.
 */
const CLOSED_VALUES: WeakMap<ReadonlySet<string>, ReadonlyMap<string, ReadonlySet<string>>> = new WeakMap();

/** Each code with members of its own: the shared members and its own, which only its details keep (GH-1846). */
const ROOT_CONTRACT_BY_CODE: ReadonlyMap<string, RootContract> = new Map(
  Object.entries(PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS_BY_CODE).map(([code, table]) => {
    const own = contractMembers(table);
    for (const [member, fields] of own) {
      const values = PM_CLI_ERROR_DETAIL_CLOSED_VALUES_BY_CODE[code]?.[member];
      if (values !== undefined) CLOSED_VALUES.set(fields, new Map(Object.entries(values).map(([field, list]) => [field, new Set(list)])));
    }
    return [code, new Map([...DETAIL_CONTRACT_FIELDS, ...own])];
  }),
);

/** Whether a producer value is a closed-vocabulary constant of its place's contract, kept as it is. */
function isClosedValue(contract: DetailContract, key: string, entry: unknown): boolean {
  if (typeof entry !== "string" || !isMemberContract(contract)) return false;
  return CLOSED_VALUES.get(contract)?.get(key)?.has(entry) === true;
}

/** Whether a place's contract is the field-name set of one member, rather than none or the members of `details` itself. */
function isMemberContract(contract: DetailContract): contract is ReadonlySet<string> {
  return contract instanceof Set;
}

/** The contract members of the details of an error with this code. */
function rootContractFor(code: unknown): RootContract {
  return (typeof code === "string" ? ROOT_CONTRACT_BY_CODE.get(code) : undefined) ?? DETAIL_CONTRACT_FIELDS;
}

/**
 * Which producer keys keep their names at one place: none, the contract
 * members of a `details` dictionary itself (a {@link RootContract}), or the
 * field names of the contract member the place lies under.
 */
type DetailContract = ReadonlySet<string> | RootContract | undefined;

/** The rules one place applies to what is read from it: the token reading, the position and the contract. */
interface Place {
  readonly tokenField: boolean;
  readonly position: Position;
  readonly contract: DetailContract;
}

/** One redacted copy of an object and the place whose rules made it. */
interface RedactedCopy extends Place {
  readonly copy: unknown;
}

/** Whether a producer key is a contract name where it stands. */
function keepsContractName(contract: DetailContract, key: string): boolean {
  return contract?.has(key) === true;
}

/**
 * The contract of a child: a `details` dictionary opens one, a contract
 * member names its fields, and those hold under each of its contract fields.
 * A key the contract does not list is a producer key, and so is everything
 * under it.
 */
function childContract(position: Position, contract: DetailContract, key: string, root: RootContract): DetailContract {
  if (position !== "producer") return key === "details" ? root : undefined;
  if (contract instanceof Map) return contract.get(key);
  return keepsContractName(contract, key) ? contract : undefined;
}

/**
 * Where a value sits decides what may change. `schema` objects (the guidance
 * and its recovery payload) keep their keys and their fixed contract fields.
 * `typed` objects (every other host-declared structure, such as recovery
 * candidates or side effects) keep their keys, and only their values are
 * redacted. `producer` dictionaries (diagnostic `details`, at any depth) are
 * arbitrary, so their keys and all of their strings are redacted, whatever
 * their names.
 */
type Position = "schema" | "typed" | "producer";

function childPosition(position: Position, key: string): Position {
  if (position === "producer" || key === "details") return "producer";
  return position === "schema" && key === "recovery" ? "schema" : "typed";
}

/** Producers may key diagnostics by a source URL; a redacted key that collides gets a numbered suffix. */
function redactKey(key: string, copy: Record<string, unknown>, pass: RedactionPass): string {
  const safe = redactUrlCredentialsInText(key);
  if (safe !== key) pass.changed = true;
  // Original keys are unique, so only a key a redacted one already took can collide.
  let candidate = safe;
  for (let suffix = 2; Object.hasOwn(copy, candidate); suffix += 1) candidate = `${safe} (${suffix})`;
  return candidate;
}

function redactString(value: string, pass: RedactionPass, tokenField: boolean, position: Position): string {
  // A whole argv token loses its userinfo even when it contains whitespace; the
  // fragment rule then also catches a token a producer cut before its `@`.
  const redacted = redactUrlCredentialsInText(tokenField ? redactUrlCredentialsInToken(value) : value);
  if (redacted !== value) {
    pass.changed = true;
    if (position !== "producer") pass.changedOutsideDetails = true;
  }
  return redacted;
}

/**
 * Schema entries copied whole: the fixed contract strings, and the
 * code-defined rejected-credentials source, so every pass builds the same step.
 */
function isVerbatimSchemaEntry(position: Position, key: string, entry: unknown): boolean {
  if (position !== "schema") return false;
  return key === "urlCredentialsRejected" || (FIXED_CONTRACT_FIELDS.has(key) && typeof entry === "string");
}

function redactValue(value: unknown, pass: RedactionPass, tokenField: boolean, position: Position, contract?: DetailContract): unknown {
  // The credential steps are this module's own text; redacting them again would garble and duplicate them.
  if (typeof value === "string") return pass.ownTexts.has(value) ? value : redactString(value, pass, tokenField, position);
  if (typeof value !== "object" || value === null) return value;
  return redactObject(value, pass, { tokenField, position, contract });
}

/** Redact a list or a dictionary by one place's rules, once for that place however often it is reached there. */
function redactObject(value: object, pass: RedactionPass, place: Place): unknown {
  const places = pass.copies.get(value) ?? [];
  const existing = places.find((made) => made.tokenField === place.tokenField && made.position === place.position && made.contract === place.contract);
  if (existing !== undefined) return existing.copy;
  // Registered before descending, so a cycle closes on the copy being built.
  const copy: unknown[] | Record<string, unknown> = Array.isArray(value) ? [] : {};
  pass.copies.set(value, [...places, { ...place, copy }]);
  if (Array.isArray(copy)) {
    for (const entry of value as unknown[]) copy.push(redactValue(entry, pass, place.tokenField, place.position, place.contract));
  } else {
    redactMembers(value, copy, pass, place);
  }
  return copy;
}

/** Fill a dictionary's copy: each key by the rules of its place, each value by the rules of the place its key opens. */
function redactMembers(value: object, copy: Record<string, unknown>, pass: RedactionPass, { tokenField, position, contract }: Place): void {
  for (const [key, entry] of Object.entries(value)) {
    if (
      isVerbatimSchemaEntry(position, key, entry) ||
      (position === "producer" && isClosedValue(contract, key, entry)) ||
      (key === "title" && value === pass.titled?.guidance && entry === pass.titled.title)
    ) {
      copy[key] = entry;
      continue;
    }
    const safeKey = position === "producer" && !keepsContractName(contract, key) ? redactKey(key, copy, pass) : key;
    const tokens = tokenField || ARGV_TOKEN_FIELDS.has(key);
    copy[safeKey] = redactValue(entry, pass, tokens, childPosition(position, key), childContract(position, contract, key, pass.root));
  }
}

type RecoveryShape = { suggested_retry?: string; suggested_retry_args?: string[] };

/**
 * Fit a stored-item refusal's redacted details to
 * {@link STORED_ITEM_DETAILS_MAX_BYTES} again, in place: removing URL userinfo
 * can lengthen an entry (`a:b@h` becomes `[redacted]@h`). Trailing sample
 * entries leave first, `total` still counts every entry, and `truncated` says
 * the sample holds fewer (CodeRabbit on PR #1848).
 */
function refitStoredItemDetails(details: unknown): void {
  if (typeof details !== "object" || details === null) return;
  const fitted = details as { sample?: unknown; truncated?: unknown };
  const sample: unknown = fitted.sample;
  if (!Array.isArray(sample) || sample.length === 0 || jsonBytes(fitted) <= STORED_ITEM_DETAILS_MAX_BYTES) return;
  // Entries are measured one at a time, each once, until the next would not fit: an array's JSON is its
  // entries' JSON joined by commas, so the sum is the prefix's size. Dropping one entry at a time measured the
  // remaining sample for each (Codex review round 55 on PR #1848), and halving the count still measured a
  // dominant first entry in every probe (round 56).
  fitted.truncated = true;
  fitted.sample = [];
  let bytes = jsonBytes(fitted);
  let kept = 0;
  while (kept < sample.length - 1) {
    bytes += jsonBytes([sample[kept]]) - EMPTY_ARRAY_BYTES + (kept > 0 ? 1 : 0);
    if (bytes > STORED_ITEM_DETAILS_MAX_BYTES) break;
    kept += 1;
  }
  fitted.sample = sample.slice(0, kept);
}

/** The bytes of `[]`, which a one-entry array's JSON adds around the entry. */
const EMPTY_ARRAY_BYTES = 2;

/**
 * The UTF-8 bytes of a value's JSON, or none where it has no JSON (a cycle, a
 * BigInt), so that it fits. Such details are never rendered, since the
 * formatters refuse them on admission, so they are not refitted: measuring a
 * cyclic copy threw, where both releases returned it redacted (Codex review
 * round 54 on PR #1848).
 */
function jsonBytes(value: unknown): number {
  try {
    return storedItemDetailsBytes(value);
  } catch {
    return 0;
  }
}

/**
 * Titles of typed refusals whose message is no good title: it holds evidence
 * names, or stored values and definitions that a cut could turn into what reads
 * as a URL credential (GH-1846). Each is a constant, so it says nothing about
 * a secret and is kept as the guidance's title even where an argument repeats
 * it; an argument that repeats it is still redacted.
 */
export const FIXED_REFUSAL_TITLES: ReadonlyMap<string, string> = new Map([
  ["close_validation_missing_fields", "Close is missing required evidence"],
  ["schema_field_unreadable_items", "Field registration would leave stored items unreadable"],
  ["schema_field_unchecked_items", "Field registration could not check every stored item"],
]);

/**
 * Redact one refusal's guidance before it becomes a JSON envelope or text,
 * so the diagnostic budget and output accounting measure what is delivered.
 * When anything was removed or the invocation carried credentials, the
 * executable retry is withheld, since it would run a different command, and
 * the guidance gains one leading credential step: restore the redacted
 * credentials, or, when the refusal rejected those credentials themselves
 * (`urlCredentialsRejected`), replay without them. Returns the original object otherwise.
 */
export function redactGuidanceCredentials<
  T extends { code?: string; recovery?: RecoveryShape; nextSteps?: string[]; urlCredentialsRejected?: { source: string } },
>(guidance: T): T {
  const rejected = guidance.urlCredentialsRejected;
  const leadingStep = rejected === undefined ? RESTORE_CREDENTIALS_STEP : rejectedCredentialsStep(rejected.source);
  const ownSteps = new Set([RESTORE_CREDENTIALS_STEP, leadingStep]);
  const fixedTitle = FIXED_REFUSAL_TITLES.get(guidance.code ?? "");
  const pass: RedactionPass = {
    copies: new Map(),
    changed: false,
    changedOutsideDetails: false,
    ownTexts: ownSteps,
    ...(fixedTitle === undefined ? {} : { titled: { guidance, title: fixedTitle } }),
    root: rootContractFor(guidance.code),
  };
  const safe = redactValue(guidance, pass, false, "schema") as T;
  const carried = invocationCarriesUrlCredentials();
  if (!pass.changed && !carried) return guidance;
  // Removing a credential can lengthen a stored-item sample past the bytes its producer fitted it to.
  if (STORED_ITEM_REFUSAL_CODES.has(guidance.code ?? "")) refitStoredItemDetails((safe as { details?: unknown }).details);
  // Only stored evidence under `details` changed (a stored path that reads as a URL credential) and the
  // invocation carries none: the retry runs the same command and nothing needs restoring.
  if (!pass.changedOutsideDetails && !carried) return safe;
  if (safe.recovery) safe.recovery = { ...safe.recovery, suggested_retry: undefined, suggested_retry_args: undefined };
  // First, so a bounded rendering that drops trailing steps keeps it.
  const steps = (safe.nextSteps ?? []).filter((step) => !ownSteps.has(step));
  safe.nextSteps = [leadingStep, ...steps];
  return safe;
}
