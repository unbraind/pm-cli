/**
 * @module sdk/extension/command-options
 *
 * Definition-driven extension command option grammar shared by every caller:
 * CLI argv dispatch, `PmClient.run`, MCP, and the extension test harness all
 * fold declared flag spellings into the handler key, apply declared defaults,
 * and coerce values through the functions in this module (pm-gh1665).
 */
import { isDeepStrictEqual } from "node:util";
import { resolvePmCommandOperation } from "../cli-contracts/command-aliases.js";
import {
  describeFlagScalarValueFailure,
  type FlagScalarValueFailure,
  resolveExtensionFlagValueContract,
  resolveExtensionLongFlagName,
  EXIT_CODE,
  PmCliError,
  flattenFlagListValue,
  resolveFlagValueKind,
  type FlagDefinition,
} from "../runtime-primitives.js";
import { RESERVED_EXTENSION_HOST_FLAG_NAMES } from "../../core/extensions/reserved-host-flags.js";

/** Flag metadata consumed by loose-option parsing across core and extension commands. */
export interface LooseCommandFlagDefinition {
  /** Canonical long option token. */
  long?: string;
  /** Optional short option token. */
  short?: string;
  /** Backward-compatible aliases emitted by core command contracts. */
  aliases?: string[];
  /** Canonical runtime value kind. */
  value_type?: string;
  /** Backward-compatible runtime value kind alias. */
  type?: string;
  /** Whether the option can be supplied to the command. */
  enabled?: boolean;
  /** Whether callers must provide the option. */
  required?: boolean;
  /** Whether repeated or comma-delimited values accumulate. */
  list?: boolean;
  /** Whether repeated occurrences accumulate without splitting commas. */
  repeatable?: boolean;
  /** Value used when callers omit the option. */
  default?: unknown;
  /** `strict` refuses malformed number/boolean tokens before dispatch; `coerce` (default) forwards them. */
  value_validation?: string;
}
const UNSAFE_LOOSE_OPTION_KEYS = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);
const LOOSE_OPTION_OCCURRENCES = Symbol("looseOptionOccurrences");

interface LooseOptionsWithOccurrences extends Record<string, unknown> {
  [LOOSE_OPTION_OCCURRENCES]?: ParsedLooseOptionToken[];
}

function toLooseOptionKey(rawKey: string): string {
  const key = rawKey.trim().toLowerCase();
  return key.replaceAll(/-([a-z0-9])/g, (_match, group: string) =>
    group.toUpperCase(),
  );
}

function setLooseOptionValue(
  options: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  const existing = options[key];
  if (existing === undefined) {
    options[key] = value;
    return;
  }
  if (Array.isArray(existing)) {
    existing.push(value);
    options[key] = existing;
    return;
  }
  options[key] = [existing, value];
}

interface ParsedLooseOptionToken {
  consumed: number;
  key: string;
  value: unknown;
  /** True when the value was attached with `=`, as opposed to a following token. */
  attached?: boolean;
}

function parseLooseOptionToken(
  args: string[],
  index: number,
): ParsedLooseOptionToken | null {
  const token = args[index];
  if (!token.startsWith("-") || token === "-" || token === "--") {
    return null;
  }

  if (!token.startsWith("--")) {
    const equalsIndex = token.indexOf("=");
    if (equalsIndex >= 0) {
      return {
        consumed: 1,
        key: token.slice(1, equalsIndex).trim(),
        value: token.slice(equalsIndex + 1),
        attached: true,
      };
    }
    const key = token.slice(1).trim();
    const next = args[index + 1];
    if (typeof next === "string" && !next.startsWith("-")) {
      return {
        consumed: 2,
        key,
        value: next,
      };
    }
    return {
      consumed: 1,
      key,
      value: true,
    };
  }

  const equalsIndex = token.indexOf("=");
  if (equalsIndex >= 0) {
    return {
      consumed: 1,
      key: token.slice(2, equalsIndex).trim(),
      value: token.slice(equalsIndex + 1),
      attached: true,
    };
  }

  if (token.startsWith("--no-")) {
    return {
      consumed: 1,
      key: token.slice(5).trim(),
      value: false,
    };
  }

  const key = token.slice(2).trim();
  const next = args[index + 1];
  if (typeof next === "string" && !next.startsWith("-")) {
    return {
      consumed: 2,
      key,
      value: next,
    };
  }
  return {
    consumed: 1,
    key,
    value: true,
  };
}

function isUnsafeLooseOptionKey(key: string): boolean {
  return UNSAFE_LOOSE_OPTION_KEYS.has(key);
}

type LooseOptionCoercionKind = "string" | "number" | "boolean";

/** The value kind a declared flag coerces to (`bool` and other supported spellings included), or null when untyped. */
export function resolveLooseOptionCoercionKind(
  definition: LooseCommandFlagDefinition,
): LooseOptionCoercionKind | null {
  // `value_type` is the canonical field; the deprecated `type` alias resolves
  // only when `value_type` is absent (FlagDefinition documents this precedence).
  const raw =
    (typeof definition.value_type === "string"
      ? definition.value_type
      : undefined) ??
    (typeof definition.type === "string" ? definition.type : undefined);
  return resolveFlagValueKind(raw);
}

function collectLooseOptionKeys(
  definition: LooseCommandFlagDefinition,
): string[] {
  const keys: string[] = [];
  const long =
    resolveExtensionLongFlagName(definition.long) ?? "";
  const short =
    typeof definition.short === "string" ? definition.short.trim() : "";
  if (long.startsWith("--")) {
    const normalized = toLooseOptionKey(long.slice(2));
    if (normalized.length > 0 && !isUnsafeLooseOptionKey(normalized)) {
      keys.push(normalized);
    }
  }
  if (short.startsWith("-") && !short.startsWith("--")) {
    const normalized = toLooseOptionKey(short.slice(1));
    if (normalized.length > 0 && !isUnsafeLooseOptionKey(normalized)) {
      keys.push(normalized);
    }
  }
  return [...new Set(keys)];
}

/** Collect every option key the declared flags answer to: each long flag's camel-case key and each short letter. */
export function collectLooseCommandOptionKeysForDefinitions(
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
): Set<string> {
  const keys = new Set<string>();
  for (const definition of definitions) {
    for (const key of collectLooseOptionKeys(definition)) {
      keys.add(key);
    }
    const stored = shortOnlyStoredKey(definition);
    if (stored !== undefined) keys.add(stored);
  }
  return keys;
}

function resolveCanonicalLooseOptionKey(
  definition: LooseCommandFlagDefinition,
): string | null {
  const long =
    resolveExtensionLongFlagName(definition.long) ?? "";
  if (long.startsWith("--")) {
    const normalized = toLooseOptionKey(long.slice(2));
    if (normalized.length > 0 && !isUnsafeLooseOptionKey(normalized)) {
      return normalized;
    }
  }
  return collectLooseOptionKeys(definition)[0] ?? null;
}

/** The key Commander stores a flag under that has only a short letter, which keeps its case (`-S` -> `S`). */
function shortOnlyStoredKey({ long, short }: LooseCommandFlagDefinition): string | undefined {
  const letter = long === undefined && typeof short === "string" ? short.trim().slice(1) : "";
  return letter.length > 0 && !isUnsafeLooseOptionKey(letter) ? letter : undefined;
}

/** The handler key of every declaration. */
function collectCanonicalLooseOptionKeys(definitions: ReadonlyArray<LooseCommandFlagDefinition>): Set<string> {
  return new Set(definitions.map((definition) => resolveCanonicalLooseOptionKey(definition)).filter((key): key is string => key !== null));
}

/** The keys that supply a flag: a lower-cased short alias (`-S` -> `s`) never takes another flag's own key (`--s`). */
function collectOwnedLooseOptionKeys(definition: LooseCommandFlagDefinition, canonicalKeys: ReadonlySet<string>): string[] {
  const canonical = resolveCanonicalLooseOptionKey(definition);
  return collectLooseOptionKeys(definition).filter((key) => key === canonical || !canonicalKeys.has(key));
}

/** The keys that prove an option was given: a flag with only a short letter that shares its handler key counts by that letter alone. */
function collectSuppliedLooseOptionKeys(definition: LooseCommandFlagDefinition, definitions: ReadonlyArray<LooseCommandFlagDefinition>, canonicalKeys: ReadonlySet<string>): string[] {
  const stored = shortOnlyStoredKey(definition);
  if (stored === undefined) return collectOwnedLooseOptionKeys(definition, canonicalKeys);
  const handlerKey = resolveCanonicalLooseOptionKey(definition);
  const isShared = definitions.some((other) => other !== definition && resolveCanonicalLooseOptionKey(other) === handlerKey);
  return isShared ? [stored] : [...new Set([...collectLooseOptionKeys(definition), stored])];
}

/**
 * Commander stores a flag that has only an uppercase short letter (`-S`) under
 * `S`, while its handler key is `s`. Deliver the handler key as well, so the
 * flag counts as supplied and is coerced like any other. A key that a second
 * declaration also uses is left alone.
 */
export function deliverShortOnlyOptionKeys(options: Record<string, unknown>, definitions: ReadonlyArray<LooseCommandFlagDefinition>): void {
  const handlerKeys = definitions.map((definition) => resolveCanonicalLooseOptionKey(definition));
  for (const [index, definition] of definitions.entries()) {
    const handlerKey = handlerKeys[index];
    const stored = shortOnlyStoredKey(definition);
    if (stored === undefined || handlerKey === null || options[stored] === undefined) continue;
    if (options[handlerKey] === undefined && handlerKeys.indexOf(handlerKey) === handlerKeys.lastIndexOf(handlerKey)) options[handlerKey] = options[stored];
  }
}

function formatLooseOptionLabel(
  definition: LooseCommandFlagDefinition,
): string | null {
  // An inline declaration (`--from-tracker <path>`) is labelled by its flag token alone (pm-gh1727 review).
  const long = resolveExtensionLongFlagName(definition.long) ?? "";
  if (long.startsWith("--") && long.length > 2) {
    return long;
  }
  const short =
    typeof definition.short === "string" ? definition.short.trim() : "";
  if (short.startsWith("-") && !short.startsWith("--") && short.length > 1) {
    return short;
  }
  return null;
}

/**
 * The flags an unknown-option refusal lists (pm-4of199). By default every
 * validated definition is listed; an extension-created command lists only
 * its declared flags and the host flags it inherits, because the host
 * definitions it is also validated against include controls it refuses.
 */
export interface LooseOptionRefusalListing {
  /** Definitions whose labels are listed, in place of every validated definition. */
  definitions?: ReadonlyArray<LooseCommandFlagDefinition>;
  /** Host flags listed after the definitions' labels. */
  inheritedFlags?: readonly string[];
}

/** Labels an unknown-option refusal lists: the listing's definitions (default: every validated one), then its host flags. */
function collectRefusalListingLabels(
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
  listing: LooseOptionRefusalListing,
): string[] {
  const labels = (listing.definitions ?? definitions)
    .map((definition) => formatLooseOptionLabel(definition))
    .filter((label): label is string => label !== null);
  return [...labels, ...(listing.inheritedFlags ?? [])];
}

/** Refuse an option no declaration owns, a disabled flag that was supplied, or a required flag that is missing, naming the command and its accepted flags. */
export function validateLooseCommandOptionsWithFlagDefinitions(
  options: Record<string, unknown>,
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
  commandPath: string,
  listing: LooseOptionRefusalListing = {},
): void {
  if (definitions.length === 0) {
    return;
  }
  const allowed = new Set<string>();
  const disabled = new Map<string, string>();
  const required: Array<{ keys: string[]; label: string; definition: LooseCommandFlagDefinition }> = [];
  const labels = collectRefusalListingLabels(definitions, listing);
  const canonicalKeys = collectCanonicalLooseOptionKeys(definitions);
  for (const definition of definitions) {
    const keys = collectSuppliedLooseOptionKeys(definition, definitions, canonicalKeys);
    const normalizedLabel = formatLooseOptionLabel(definition);
    for (const key of keys) {
      allowed.add(key);
      if (definition.enabled === false) {
        disabled.set(key, normalizedLabel as string);
      }
    }
    if (
      definition.required === true &&
      definition.enabled !== false &&
      keys.length > 0
    ) {
      required.push({ keys, label: normalizedLabel as string, definition });
    }
  }
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) {
      refuseUnknownExtensionOption(`--${key}`, `--${key}`, commandPath, labels);
    }
    const disabledLabel = disabled.get(key);
    if (disabledLabel) {
      refuseDisabledExtensionOption(disabledLabel, commandPath);
    }
  }
  const missing = required.filter(
    (entry) =>
      !entry.keys.some(
        (key) => Object.hasOwn(options, key) && (entry.definition.list !== true || hasLooseListEntries(entry.definition, options[key])),
      ),
  );
  refuseMissingRequiredExtensionOptions(
    missing.map(({ definition, label }) => ({ definition, handlerKey: resolveCanonicalLooseOptionKey(definition) as string, label })),
    commandPath,
    false,
  );
}

/**
 * Refuse an option the command does not accept. `supplied` is the spelling the
 * caller used (an argv token, or a direct caller's option key); `flag` is its
 * dashed form, the structured field every unknown-option refusal carries.
 */
function refuseUnknownExtensionOption(
  supplied: string,
  flag: string,
  commandPath: string,
  labels: readonly string[],
): never {
  const expected = labels.length > 0 ? ` Expected one of: ${[...new Set(labels)].join(", ")}.` : "";
  throw new PmCliError(
    `Unknown option '${supplied}' for extension command '${commandPath}'.${expected}`,
    EXIT_CODE.USAGE,
    {
      code: "unknown_option",
      flag,
      required: `Use a flag the command accepts; run pm contracts --command ${commandPath} --flags-only --json to list them.`,
    },
  );
}

/** Refuse a supplied flag its declaration disables, with a stable code (pm-gh1727). */
function refuseDisabledExtensionOption(label: string, commandPath: string): never {
  throw new PmCliError(
    `Option '${label}' is disabled for extension command '${commandPath}'.`,
    EXIT_CODE.USAGE,
    {
      code: "extension_option_disabled",
      flag: label,
      required: `Remove ${label}; the command declares it with enabled: false.`,
      why: "A disabled declaration keeps the flag in the contract while refusing every value for it.",
      examples: [`pm ${commandPath} --help`],
      nextSteps: [`Run pm contracts --command ${commandPath} --flags-only --json to list the flags this command accepts.`],
    },
  );
}

/** A required flag an invocation did not supply: its declaration, the handler key a direct caller passes, and its label. */
interface MissingExtensionOption {
  definition: LooseCommandFlagDefinition;
  handlerKey: string;
  label: string;
}

/** Spell a flag as the CLI takes it: a switch alone, any other flag with its value placeholder. */
function formatExtensionOptionUsage({ definition, label }: MissingExtensionOption): string {
  const value = resolveExtensionFlagValueContract(definition as Parameters<typeof resolveExtensionFlagValueContract>[0]);
  if (value.value_arity === "none") return label;
  return value.value_arity === "optional" ? `${label} [${value.value_name}]` : `${label} <${value.value_name}>`;
}

/**
 * Refuse every missing required flag at once, with the code the CLI guidance
 * has always reported, so direct callers (`PmClient.run`, the test harness) no
 * longer have to match the English message (pm-gh1727), and no caller needs one
 * attempt per flag (GH-1927). `flag` and `field` name the first one, where
 * `field` is the handler key a direct caller passes, and `recovery.missing`
 * lists the flags for the CLI retry. `handlerKeys` adds `details.missing`, which
 * pairs flag and handler key of each one for a direct caller; argv callers do
 * not need the keys. Returns when nothing is missing.
 */
function refuseMissingRequiredExtensionOptions(missing: readonly MissingExtensionOption[], commandPath: string, handlerKeys: boolean): void {
  const [first] = missing;
  if (first === undefined) return;
  const usages = missing.map(formatExtensionOptionUsage);
  const several = missing.length > 1;
  throw new PmCliError(
    `Missing required option${several ? "s" : ""} ${missing.map(({ label }) => `'${label}'`).join(", ")} for extension command '${commandPath}'.`,
    EXIT_CODE.USAGE,
    {
      code: "missing_required_option",
      flag: first.label,
      field: first.handlerKey,
      required: `Pass ${usages.join(", ")}.`,
      why: `The command declares ${several ? "these flags" : "this flag"} as required, so pm refuses the invocation before the extension handler runs.`,
      examples: [`pm ${commandPath} ${usages.join(" ")}`],
      nextSteps: [`Run pm contracts --command ${commandPath} --flags-only --json to read each flag's sdk_option key.`],
      recovery: { missing: missing.map(({ label }) => label) },
      ...(handlerKeys ? { details: { missing: missing.map(({ label, handlerKey }) => ({ flag: label, field: handlerKey })) } } : {}),
    },
  );
}

/** Coerce a scalar value to a string. Existing strings pass through untouched and the `null`/`undefined` sentinels are preserved so an explicitly-cleared flag stays distinguishable from an omitted one; every other primitive is stringified. */
function coerceLooseStringOptionValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || value === undefined) {
    return value;
  }
  return String(value);
}

/** Coerce a scalar value to a number. Existing numbers pass through; a non-blank numeric string is parsed and adopted only when it yields a finite number, otherwise the original value is returned unchanged so malformed input reaches validation rather than silently degrading to `NaN`. */
function coerceLooseNumberOptionValue(value: unknown): unknown {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  return value;
}

/** Coerce a scalar value to a boolean. Booleans pass through; the case-insensitive tokens `true`/`1` and `false`/`0` map to their boolean values and any other input is returned unchanged for validation to reject. */
function coerceLooseBooleanOptionValue(value: unknown): unknown {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") {
      return true;
    }
    if (normalized === "false" || normalized === "0") {
      return false;
    }
  }
  return value;
}

// Per-kind scalar coercers dispatched by the declared flag value type. The table
// keeps `coerceLooseOptionValue` a flat array-or-scalar branch instead of a
// per-kind `if` ladder.
const LOOSE_OPTION_VALUE_COERCERS: Record<
  LooseOptionCoercionKind,
  (value: unknown) => unknown
> = {
  string: coerceLooseStringOptionValue,
  number: coerceLooseNumberOptionValue,
  boolean: coerceLooseBooleanOptionValue,
};

function coerceLooseOptionValue(
  value: unknown,
  kind: LooseOptionCoercionKind,
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => coerceLooseOptionValue(entry, kind));
  }
  return LOOSE_OPTION_VALUE_COERCERS[kind](value);
}

/**
 * Normalize an accumulated extension flag while preserving the semantic
 * difference between the canonical CSV-friendly `list` form and the
 * package-author `repeatable` alias. Both accumulate occurrences in order;
 * `repeatable` additionally preserves commas inside each occurrence so
 * structured values such as `id=pm-a,kind=related` remain atomic.
 */
function normalizeAccumulatedFlagValue(
  value: unknown,
  kind: LooseOptionCoercionKind | null,
  preserveOccurrenceCommas: boolean,
): unknown[] {
  const entries = preserveOccurrenceCommas
    ? (Array.isArray(value) ? value.flat(Infinity) : [value]).filter(
        (entry) => entry !== undefined && entry !== null && entry !== "",
      )
    : flattenFlagListValue(value);
  return kind
    ? entries.map((entry) => coerceLooseOptionValue(entry, kind))
    : entries;
}

/** Whether a list value keeps at least one entry once normalized: `--ids ""`, `[""]` and `[[]]` carry none. */
function hasLooseListEntries(definition: LooseCommandFlagDefinition, value: unknown): boolean {
  return normalizeAccumulatedFlagValue(value, null, definition.repeatable === true).length > 0;
}

/** Resolve the value applied when a flag is omitted entirely. List flags wrap the default into an accumulated array; scalar flags coerce by declared kind. */
function applyFlagDefault(
  defaultValue: unknown,
  kind: LooseOptionCoercionKind | null,
  isListFlag: boolean,
  preserveOccurrenceCommas: boolean,
): unknown {
  if (isListFlag) {
    return normalizeAccumulatedFlagValue(
      defaultValue,
      kind,
      preserveOccurrenceCommas,
    );
  }
  return kind ? coerceLooseOptionValue(defaultValue, kind) : defaultValue;
}

/**
 * Preserve parse-time value order for list flags whose long and short aliases
 * are interleaved. When no recorded occurrence names this flag, the value
 * came from elsewhere (Commander parsed `--tags a` while only an unrelated
 * attached `--enabled=1` reached the loose parser), so the fallback is kept:
 * an empty filter result would silently drop every value (pm-gh1726 review).
 */
function readOrderedLooseListValues(
  occurrenceSource: Record<string, unknown>,
  optionKeys: readonly string[],
  fallback: unknown,
): unknown {
  const matching = readLooseOccurrences(occurrenceSource, optionKeys);
  return matching.length === 0 ? fallback : matching.map((occurrence) => occurrence.value);
}

/** Whether a declared `boolean` flag is a value-less switch (as opposed to the legacy `bool` optional-value grammar), per the shared value contract. */
function isBooleanSwitchDefinition(
  definition: LooseCommandFlagDefinition,
): boolean {
  return (
    resolveExtensionFlagValueContract(
      definition as Parameters<typeof resolveExtensionFlagValueContract>[0],
    ).value_arity === "none"
  );
}

/** Throw the typed usage refusal for one malformed strict scalar token. */
function refuseStrictScalarValue(
  definition: LooseCommandFlagDefinition,
  kind: Exclude<LooseOptionCoercionKind, "string">,
  entry: unknown,
  expected: string,
  commandPath: string | undefined,
): never {
  // A definition with a resolvable canonical key always has a printable label.
  const label = formatLooseOptionLabel(definition) as string;
  const scope = commandPath ? ` for extension command '${commandPath}'` : "";
  const received = entry === true ? "no value" : JSON.stringify(entry);
  throw new PmCliError(
    `Option '${label}'${scope} expects ${expected}; received ${received}.`,
    EXIT_CODE.USAGE,
    {
      code: "extension_flag_value_invalid",
      flag: label,
      required: `Pass ${label} ${kind === "number" ? "<number>" : "<true|false|1|0>"}.`,
      why: `The flag declares value_type ${kind} with value_validation strict, so a malformed token is refused before the extension handler runs.`,
      nextSteps: [
        `Re-run with a valid ${kind} value for ${label}.`,
        `Run pm ${commandPath ?? "<command>"} --help to review the declared flag contract.`,
      ],
    },
  );
}

/** Whether the definition opts into strict refusal for a typed scalar. Registration refuses strict on string flags; untyped values never reach here. */
function isStrictTypedDefinition(
  definition: LooseCommandFlagDefinition,
  kind: LooseOptionCoercionKind,
): kind is Exclude<LooseOptionCoercionKind, "string"> {
  return definition.value_validation === "strict" && kind !== "string";
}

/** Read the parse-time occurrences recorded on the loose options object, if any. */
function readLooseOccurrences(
  occurrenceSource: Record<string, unknown>,
  optionKeys: readonly string[],
): ParsedLooseOptionToken[] {
  const occurrences = (occurrenceSource as LooseOptionsWithOccurrences)[
    LOOSE_OPTION_OCCURRENCES
  ];
  if (!occurrences) {
    return [];
  }
  const acceptedKeys = new Set(optionKeys);
  return occurrences.filter((occurrence) => acceptedKeys.has(occurrence.key));
}

/**
 * Refuse `--switch=<token>` when the attached token is not a boolean literal.
 * A following positional token is not an attached value: the switch keeps its
 * presence semantics and the token stays positional.
 */
function refuseMalformedAttachedSwitchValues(
  definition: LooseCommandFlagDefinition,
  optionKeys: readonly string[],
  occurrenceSource: Record<string, unknown>,
  commandPath: string | undefined,
): void {
  if (!isBooleanSwitchDefinition(definition)) {
    return;
  }
  for (const occurrence of readLooseOccurrences(occurrenceSource, optionKeys)) {
    if (occurrence.attached !== true) continue;
    const values = definition.list === true && definition.repeatable !== true
      ? flattenFlagListValue(occurrence.value)
      : [occurrence.value];
    for (const value of values) {
      const failure = describeFlagScalarValueFailure(
        coerceLooseOptionValue(value, "boolean"),
        "boolean",
      );
      if (failure !== null) {
        refuseStrictScalarValue(definition, "boolean", value, failure.expected, commandPath);
      }
    }
  }
}

/** Refuse an explicitly empty list entry (`--ids=`, or the empty CSV segment in `--ids=1,,2`) before list normalization silently drops it. Repeatable flags keep commas inside one occurrence, so only CSV lists split. */
function refuseEmptyStrictListEntries(
  definition: LooseCommandFlagDefinition,
  kind: Exclude<LooseOptionCoercionKind, "string">,
  rawValue: unknown,
  preserveOccurrenceCommas: boolean,
  commandPath: string | undefined,
): void {
  const occurrences = Array.isArray(rawValue) ? rawValue.flat(Infinity) : [rawValue];
  const entries = preserveOccurrenceCommas
    ? occurrences
    : occurrences.flatMap((entry) => (typeof entry === "string" ? entry.split(",") : [entry]));
  for (const entry of entries) {
    if (typeof entry === "string" && entry.trim().length === 0) {
      const failure = describeFlagScalarValueFailure(entry, kind);
      // An empty string never satisfies a number or boolean kind.
      refuseStrictScalarValue(definition, kind, entry, (failure as FlagScalarValueFailure).expected, commandPath);
    }
  }
}

/**
 * Refuse a strict-validated scalar whose coerced value is still malformed and
 * return the value to store. A `boolean` switch keeps its canonical presence
 * semantics: a following positional token that the loose parser read as its
 * value is not a malformed boolean, so the switch resolves to `true`.
 */
function validateStrictScalarOptionValue(
  definition: LooseCommandFlagDefinition,
  value: unknown,
  kind: LooseOptionCoercionKind,
  commandPath: string | undefined,
): unknown {
  if (!isStrictTypedDefinition(definition, kind)) {
    return value;
  }
  const isSwitch = kind === "boolean" && isBooleanSwitchDefinition(definition);
  const normalizeEntry = (entry: unknown): unknown => {
    const failure = describeFlagScalarValueFailure(entry, kind);
    if (failure === null) return entry;
    if (isSwitch && typeof entry === "string") return true;
    return refuseStrictScalarValue(definition, kind, entry, failure.expected, commandPath);
  };
  return Array.isArray(value) ? value.map(normalizeEntry) : normalizeEntry(value);
}

/** Fold short/alias spellings into the canonical option key: scalars keep the canonical value, list flags concatenate every spelling's values. */
function mergeAliasOptionKeys(
  coerced: Record<string, unknown>,
  canonical: string,
  optionKeys: readonly string[],
  isListFlag: boolean,
): void {
  for (const key of optionKeys) {
    if (key === canonical || !Object.hasOwn(coerced, key)) {
      continue;
    }
    if (Object.hasOwn(coerced, canonical)) {
      if (isListFlag) {
        const canonicalValue = coerced[canonical];
        const aliasValue = coerced[key];
        coerced[canonical] = [
          ...(Array.isArray(canonicalValue)
            ? canonicalValue
            : [canonicalValue]),
          ...(Array.isArray(aliasValue) ? aliasValue : [aliasValue]),
        ].filter((value) => value != null);
      }
      delete coerced[key];
      continue;
    }
    coerced[canonical] = coerced[key];
    delete coerced[key];
  }
}

/** Fold each declared flag's spellings into its handler key, apply declared defaults, and coerce values by declared type, refusing malformed strict scalars. */
export function coerceLooseCommandOptionsWithFlagDefinitions(
  options: Record<string, unknown>,
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
  occurrenceSource: Record<string, unknown> = options,
  commandPath?: string,
): Record<string, unknown> {
  if (definitions.length === 0) {
    return options;
  }
  const coerced = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(options)) {
    coerced[key] = value;
  }
  const canonicalKeys = collectCanonicalLooseOptionKeys(definitions);
  for (const definition of definitions) {
    const canonical = resolveCanonicalLooseOptionKey(definition);
    if (canonical) {
      const optionKeys = collectOwnedLooseOptionKeys(definition, canonicalKeys);
      coerceDefinedLooseOption(coerced, definition, canonical, optionKeys, occurrenceSource, commandPath);
    }
  }
  return coerced;
}

/** Fold, default, normalize, and strictly validate one declared flag in place under its canonical key. */
function coerceDefinedLooseOption(
  coerced: Record<string, unknown>,
  definition: LooseCommandFlagDefinition,
  canonical: string,
  optionKeys: readonly string[],
  occurrenceSource: Record<string, unknown>,
  commandPath: string | undefined,
): void {
  const isListFlag = definition.list === true;
  const kind = resolveLooseOptionCoercionKind(definition);
  if (kind && !isListFlag) {
    refuseMalformedScalarAliasValues(coerced, definition, canonical, optionKeys, kind, commandPath);
  }
  mergeAliasOptionKeys(coerced, canonical, optionKeys, isListFlag);
  const preserveOccurrenceCommas = definition.repeatable === true;
  if (!Object.hasOwn(coerced, canonical)) {
    // Flag was omitted entirely: apply the declared default when present.
    if (definition.default !== undefined) {
      coerced[canonical] = applyFlagDefault(
        definition.default,
        kind,
        isListFlag,
        preserveOccurrenceCommas,
      );
    }
    return;
  }
  if (kind === "boolean" && isStrictTypedDefinition(definition, kind)) {
    refuseMalformedAttachedSwitchValues(definition, optionKeys, occurrenceSource, commandPath);
  }
  if (isListFlag) {
    coerced[canonical] = coerceAccumulatedLooseOption(
      definition,
      optionKeys,
      occurrenceSource,
      coerced[canonical],
      kind,
      preserveOccurrenceCommas,
      commandPath,
    );
    return;
  }
  if (!kind) {
    return;
  }
  coerced[canonical] = validateStrictScalarOptionValue(
    definition,
    coerceLooseOptionValue(coerced[canonical], kind),
    kind,
    commandPath,
  );
}

/** Alias folding keeps the canonical scalar and drops the alias value, so a malformed alias token must be refused before it is discarded. */
function refuseMalformedScalarAliasValues(
  coerced: Record<string, unknown>,
  definition: LooseCommandFlagDefinition,
  canonical: string,
  optionKeys: readonly string[],
  kind: LooseOptionCoercionKind,
  commandPath: string | undefined,
): void {
  for (const key of optionKeys) {
    if (key !== canonical && Object.hasOwn(coerced, key)) {
      validateStrictScalarOptionValue(
        definition,
        coerceLooseOptionValue(coerced[key], kind),
        kind,
        commandPath,
      );
    }
  }
}

/** Order, normalize, and strictly validate the accumulated values of a list or repeatable flag. */
function coerceAccumulatedLooseOption(
  definition: LooseCommandFlagDefinition,
  optionKeys: readonly string[],
  occurrenceSource: Record<string, unknown>,
  current: unknown,
  kind: LooseOptionCoercionKind | null,
  preserveOccurrenceCommas: boolean,
  commandPath: string | undefined,
): unknown {
  const ordered = readOrderedLooseListValues(occurrenceSource, optionKeys, current);
  if (kind && isStrictTypedDefinition(definition, kind)) {
    refuseEmptyStrictListEntries(definition, kind, ordered, preserveOccurrenceCommas, commandPath);
  }
  const normalized = normalizeAccumulatedFlagValue(ordered, kind, preserveOccurrenceCommas);
  return kind
    ? validateStrictScalarOptionValue(definition, normalized, kind, commandPath)
    : normalized;
}

/** Parse option tokens from argv into camel-case keys, accumulating repeats and recording each occurrence in order for list and switch handling. */
export function parseLooseCommandOptions(
  args: string[],
): Record<string, unknown> {
  const options = Object.create(null) as LooseOptionsWithOccurrences;
  const occurrences: ParsedLooseOptionToken[] = [];
  Object.defineProperty(options, LOOSE_OPTION_OCCURRENCES, {
    value: occurrences,
  });
  let index = 0;
  while (index < args.length) {
    const parsed = parseLooseOptionToken(args, index);
    if (!parsed) {
      index += 1;
      continue;
    }

    const normalizedKey = toLooseOptionKey(parsed.key);
    if (normalizedKey.length === 0 || isUnsafeLooseOptionKey(normalizedKey)) {
      index += parsed.consumed;
      continue;
    }
    setLooseOptionValue(options, normalizedKey, parsed.value);
    occurrences.push({ ...parsed, key: normalizedKey });
    index += parsed.consumed;
  }
  return options;
}

/**
 * The operands in the arguments of a package command, as its command line reads them: everything
 * behind `--`, and before it each value that is no option and belongs to none. A declared flag takes
 * the values its contract states. An undeclared one may take the value behind it, which is then no
 * operand, so what is counted can be nothing else (pm-gh1958).
 */
export function readLooseOperands(args: readonly string[], definitions: ReadonlyArray<LooseCommandFlagDefinition>): string[] {
  const flags = new Map(definitions.flatMap((definition) => [...collectLooseOptionKeys(definition)].map((key) => [key, definition] as const)));
  const terminator = args.indexOf("--");
  const before = terminator < 0 ? [...args] : args.slice(0, terminator);
  const operands: string[] = [];
  for (let index = 0; index < before.length;) {
    const parsed = parseLooseOptionToken(before, index);
    if (parsed === null) operands.push(before[index]!);
    index += parsed === null ? 1 : countOptionTokens(parsed, flags.get(toLooseOptionKey(parsed.key)));
  }
  return terminator < 0 ? operands : [...operands, ...args.slice(terminator + 1)];
}

/** How many tokens an option and its value take up in front of the next argument. */
function countOptionTokens(parsed: ParsedLooseOptionToken, flag: LooseCommandFlagDefinition | undefined): number {
  const arity = flag === undefined || parsed.attached === true ? "optional" : resolveExtensionFlagValueContract(flag as FlagDefinition).value_arity;
  if (arity === "none") return 1;
  return arity === "required" ? 2 : parsed.consumed;
}

/** Remove the tokens of declared flags (and the values they consume) from argv, leaving positional operands and undeclared tokens. */
export function stripLooseCommandOptionTokens(
  args: string[],
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
): string[] {
  if (definitions.length === 0) {
    return [...args];
  }
  const knownKeys = new Set<string>();
  const booleanKeys = new Set<string>();
  for (const definition of definitions) {
    const valueKind = resolveLooseOptionCoercionKind(definition);
    for (const key of collectLooseOptionKeys(definition)) {
      knownKeys.add(key);
      if (valueKind === "boolean") {
        booleanKeys.add(key);
      }
    }
  }
  if (knownKeys.size === 0) {
    return [...args];
  }

  const stripped: string[] = [];
  let index = 0;
  while (index < args.length) {
    if (args[index] === "--") {
      stripped.push(...args.slice(index + 1));
      break;
    }
    const parsed = parseLooseOptionToken(args, index);
    if (parsed) {
      const normalizedKey = toLooseOptionKey(parsed.key);
      if (knownKeys.has(normalizedKey)) {
        const token = args[index] as string;
        const consumed =
          booleanKeys.has(normalizedKey) && !token.includes("=")
            ? 1
            : parsed.consumed;
        index += consumed;
        continue;
      }
    }
    stripped.push(args[index]);
    index += 1;
  }
  return stripped;
}

/**
 * Handler option key a declared extension flag is delivered under in
 * `context.options` — the key `pm contracts` publishes as `sdk_option` and the
 * key direct callers pass to `PmClient.run` or the test harness.
 */
export function resolveExtensionFlagOptionKey(
  definition: LooseCommandFlagDefinition,
): string | null {
  return resolveCanonicalLooseOptionKey(definition);
}

/** Normalize a command path the way extension registration does: trimmed, lower-cased, single-spaced. */
function normalizeFlagTargetCommandPath(commandPath: string): string {
  return commandPath
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter((part) => part.length > 0)
    .join(" ");
}

/** Join contributed flags by stable operation identity so canonical and compatibility command paths share one schema. */
export function collectExtensionFlagDefinitionsForCommand(
  registrations: {
    readonly flags: ReadonlyArray<{
      readonly target_command: string;
      readonly flags: readonly FlagDefinition[];
    }>;
  },
  commandPath: string,
): FlagDefinition[] {
  const normalizedCommandPath = normalizeFlagTargetCommandPath(commandPath);
  if (normalizedCommandPath.length === 0) {
    return [];
  }
  const operation = resolvePmCommandOperation(normalizedCommandPath);
  return registrations.flags
    .filter(
      (entry) =>
        resolvePmCommandOperation(
          normalizeFlagTargetCommandPath(entry.target_command),
        ) === operation,
    )
    .flatMap((entry) => [...entry.flags]);
}

/** Refuse two spellings of one declared flag that carry different values, instead of silently keeping one. */
function refuseConflictingOptionSpellings(
  definition: LooseCommandFlagDefinition,
  handlerKey: string,
  spellings: readonly [string, string],
  commandPath: string,
): never {
  // Declarations with a handler key always carry a printable long or short label.
  const label = formatLooseOptionLabel(definition) as string;
  const [first, second] = spellings;
  throw new PmCliError(
    `Options '${first}' and '${second}' both set ${label} for extension command '${commandPath}' with different values.`,
    EXIT_CODE.USAGE,
    {
      code: "extension_option_spelling_conflict",
      required: `Pass ${label} once, under the handler key '${handlerKey}'.`,
      why: `'${first}' and '${second}' are spellings of the same declared flag, and pm refuses to choose between two different values.`,
      nextSteps: [
        `Remove '${first}' or '${second}' and pass one value as '${handlerKey}'.`,
        `Run pm contracts --command ${commandPath} --flags-only --json to read each flag's sdk_option key.`,
      ],
    },
  );
}

/**
 * Normalize the options a direct caller — `PmClient.run`, an MCP tool call, or
 * the extension test harness — passes to an extension command, exactly as CLI
 * dispatch normalizes argv. Each declared spelling of a flag (`statusFilter`,
 * `status-filter`, `--status-filter`, or its short letter) folds into the
 * handler key, then declared defaults, value coercion, and strict validation
 * apply through {@link coerceLooseCommandOptionsWithFlagDefinitions}. An
 * `undefined` value counts as omitted. Two spellings of one flag with
 * different values are refused with `extension_option_spelling_conflict`.
 *
 * The refusals match CLI dispatch (pm-gh1726, pm-gh1727): a key that is
 * neither a declared spelling nor a host-owned option ({@link isDirectHostOptionKey})
 * is refused with `unknown_option` before the handler runs; a missing required
 * flag (an empty array counts as missing for a list flag) with
 * `missing_required_option`; a disabled flag with `extension_option_disabled`;
 * and an array for a flag that is not `list`/`repeatable` with
 * `extension_flag_value_invalid`, because argv never delivers one. Host-owned
 * keys pass through unchanged. A command that declares no flags is returned
 * as it is (pm-4of199 owns that refusal).
 *
 * Pass `{ undeclaredKeys: "pass" }` for a native command path an extension
 * extends or overrides (`list`): the native contract, including its aliases,
 * negated flags and settings-dependent runtime fields, owns every other key
 * there, so undeclared keys keep passing through as before. A `repeatable`
 * declaration counts as `list` here, as the loader expands it.
 */
export function normalizeDirectExtensionCommandOptions(
  options: Record<string, unknown>,
  declaredDefinitions: ReadonlyArray<LooseCommandFlagDefinition>,
  commandPath: string,
  policy: DirectExtensionOptionPolicy = {},
): Record<string, unknown> {
  if (declaredDefinitions.length === 0) {
    return options;
  }
  const definitions = declaredDefinitions.map((definition) =>
    definition.repeatable === true && definition.list !== true ? { ...definition, list: true } : definition,
  );
  const index = indexDeclaredOptionSpellings(definitions);
  const folded = foldDirectOptionSpellings(options, index, commandPath);
  // Only declared handler keys reach the shared coercer: its CLI alias folding (`-S` -> `s`) must never
  // rewrite or absorb a host-owned key a direct caller passes through.
  const handlerKeys = new Set([...index.long.values()].map(({ handlerKey }) => handlerKey));
  const declared = Object.create(null) as Record<string, unknown>;
  const passthrough = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(folded)) {
    if (handlerKeys.has(key)) {
      declared[key] = value;
    } else if (value === undefined || policy.undeclaredKeys === "pass" || isDirectHostOptionKey(key)) {
      passthrough[key] = value;
    } else {
      refuseUnknownExtensionOption(key, toDashedOptionFlag(key), commandPath, collectRefusalListingLabels(definitions, {}));
    }
  }
  refuseDirectDeclarationViolations(declared, definitions, commandPath);
  return Object.assign(
    passthrough,
    coerceLooseCommandOptionsWithFlagDefinitions(
      declared,
      definitions,
      recordDirectOptionOccurrences(declared, index),
      commandPath,
    ),
  );
}

/**
 * Record each declared direct value as an attached occurrence. A direct caller
 * names the value explicitly, as `--flag=value` does, so there is no following
 * positional token to reinterpret: a strict boolean switch given `"nonsense"`
 * is refused instead of resolving to `true` (CLI argv keeps that fallback for
 * a separated token). Array values, nested or not, become one occurrence per
 * scalar entry, matching the list coercer's recursive flattening.
 */
function recordDirectOptionOccurrences(
  folded: Record<string, unknown>,
  index: DeclaredOptionSpellingIndex,
): Record<string, unknown> {
  const handlerKeys = new Set([...index.long.values()].map(({ handlerKey }) => handlerKey));
  const occurrences: ParsedLooseOptionToken[] = Object.entries(folded)
    .filter(([key]) => handlerKeys.has(key))
    .flatMap(([key, value]) =>
      (Array.isArray(value) ? value.flat(Infinity) : [value]).map((entry) => ({ consumed: 1, key, value: entry, attached: true })),
    );
  const occurrenceSource = Object.create(null) as LooseOptionsWithOccurrences;
  Object.defineProperty(occurrenceSource, LOOSE_OPTION_OCCURRENCES, { value: occurrences });
  return occurrenceSource;
}

/**
 * Required and disabled declarations bind direct callers as they bind CLI argv.
 * Each declaration is checked against its own handler key only, so a short
 * alias (`-S`) never makes an independent flag's key (`--s`) look disabled.
 */
function refuseDirectDeclarationViolations(
  declared: Record<string, unknown>,
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
  commandPath: string,
): void {
  const missing: MissingExtensionOption[] = [];
  for (const definition of definitions) {
    const handlerKey = resolveCanonicalLooseOptionKey(definition);
    if (handlerKey === null) continue;
    // A declaration with a handler key always renders a long or short label.
    const label = formatLooseOptionLabel(definition) as string;
    const value = declared[handlerKey];
    const supplied = Object.hasOwn(declared, handlerKey);
    if (definition.enabled === false && supplied) {
      refuseDisabledExtensionOption(label, commandPath);
    }
    // A list with no entries left after normalization ([], [""], [[]]) is zero occurrences (Greptile review).
    const present = supplied && (definition.list !== true || hasLooseListEntries(definition, value));
    if (definition.required === true && definition.enabled !== false && !present) {
      missing.push({ definition, handlerKey, label });
    }
    if (definition.list !== true && Array.isArray(value)) {
      refuseDirectArrayForSingleValueFlag(label, commandPath);
    }
  }
  refuseMissingRequiredExtensionOptions(missing, commandPath, true);
}

/** Refuse an array for a flag that takes one value: argv keeps the last occurrence, so it never delivers one (pm-gh1726). */
function refuseDirectArrayForSingleValueFlag(label: string, commandPath: string): never {
  throw new PmCliError(
    `Option '${label}' for extension command '${commandPath}' takes one value; received an array.`,
    EXIT_CODE.USAGE,
    {
      code: "extension_flag_value_invalid",
      flag: label,
      required: `Pass one value for ${label}, or ask the package to declare it with list: true or repeatable: true.`,
      why: "The flag is not declared list or repeatable, so pm refuses an array before the extension handler runs instead of handing it a value of the wrong shape.",
      nextSteps: [`Run pm contracts --command ${commandPath} --flags-only --json to read each flag's value contract.`],
    },
  );
}

/**
 * Option keys the host owns on every extension command, in the camel-case and
 * snake_case spellings a direct caller may pass: each reserved host flag and
 * alias (`json`, `outputBudget`, `output_budget`, `pmPath`, `path`, ...) plus
 * the positive key of each `--no-*` switch (`extensions`, `pager`), and the
 * action-transport keys `pm_run` and `PmClient.run` accept at the top level
 * (`force`, `subcommand`, and the MCP retry keys `inputResponses` and
 * `requestState`), which reach the same option record. They pass through
 * untouched, as CLI dispatch strips the host spellings before validating
 * command options.
 */
const DIRECT_HOST_OPTION_KEYS: ReadonlySet<string> = new Set([
  // Short spellings (help's -h) are reserved from registration but name no option key (cubic review of PR #1807).
  ...[...RESERVED_EXTENSION_HOST_FLAG_NAMES].filter((flag) => flag.startsWith("--")).flatMap((flag) => {
    const body = flag.replace(/^--/u, "");
    const spellings = [body, ...(body.startsWith("no-") ? [body.slice(3)] : [])];
    return spellings.flatMap((spelling) => [toLooseOptionKey(spelling), spelling.replaceAll("-", "_")]);
  }),
  "force",
  "subcommand",
  "inputResponses",
  "requestState",
]);

/**
 * Whether a direct caller's undeclared option key is host-owned rather than a
 * misspelled or undeclared command flag. Host keys answer to the spellings a
 * declared flag answers to: the key itself, or its dashed form (`--json`,
 * `output-budget`).
 */
function isDirectHostOptionKey(key: string): boolean {
  return DIRECT_HOST_OPTION_KEYS.has(key) || DIRECT_HOST_OPTION_KEYS.has(toLooseOptionKey(key.replace(/^-{1,2}/u, "")));
}

/** Whether a direct call can mean an option of a command, or one of the host, by a name. */
export function isDirectOptionName(name: string, declaredDefinitions: ReadonlyArray<LooseCommandFlagDefinition>, policy: DirectExtensionOptionPolicy): boolean {
  return isDirectHostOptionKey(name) || isCommandOptionName(name, declaredDefinitions, policy);
}

/**
 * Whether a name is an option of a command itself: one it declares, in any spelling,
 * or, on a native path, any name, since the native contract owns the names an
 * extension does not declare there.
 */
export function isCommandOptionName(name: string, declaredDefinitions: ReadonlyArray<LooseCommandFlagDefinition>, policy: DirectExtensionOptionPolicy): boolean {
  if (policy.undeclaredKeys === "pass") return true;
  const index = indexDeclaredOptionSpellings([...declaredDefinitions]);
  const { spelling } = resolveNegatedBooleanSpelling(index, name, true, "");
  return spelling !== name || resolveDeclaredOptionSpelling(index, spelling) !== undefined;
}

/** Render a direct caller's option key as the dashed flag an unknown-option refusal names (`typoKey` -> `--typo-key`). */
function toDashedOptionFlag(key: string): string {
  return `--${key
    .replace(/^-+/u, "")
    .replace(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .replaceAll("_", "-")
    .toLowerCase()}`;
}

/** How {@link normalizeDirectExtensionCommandOptions} treats a key no declaration or host flag owns. */
export interface DirectExtensionOptionPolicy {
  /** `refuse` (default) for an extension-created command; `pass` for a native command path an extension extends. */
  undeclaredKeys?: "refuse" | "pass";
}

/** A declared flag reachable through one direct-caller spelling. */
interface DeclaredOptionSpelling {
  handlerKey: string;
  definition: LooseCommandFlagDefinition;
}

/**
 * Direct-caller spellings of the declared flags. Long spellings fold through
 * the CLI's camel-case key; short letters stay case-sensitive, as Commander
 * keeps `-s` and `-S` distinct on the CLI. The first declaration of a spelling
 * owns it.
 */
interface DeclaredOptionSpellingIndex {
  long: Map<string, DeclaredOptionSpelling>;
  short: Map<string, DeclaredOptionSpelling>;
}

/** Index every declared long and short spelling by the handler key it folds into. */
function indexDeclaredOptionSpellings(
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
): DeclaredOptionSpellingIndex {
  const index: DeclaredOptionSpellingIndex = { long: new Map(), short: new Map() };
  const claim = (map: Map<string, DeclaredOptionSpelling>, spelling: string, entry: DeclaredOptionSpelling): void => {
    if (spelling.length > 0 && !map.has(spelling)) map.set(spelling, entry);
  };
  for (const definition of definitions) {
    const handlerKey = resolveCanonicalLooseOptionKey(definition);
    if (handlerKey === null) continue;
    const entry = { handlerKey, definition };
    claim(index.long, handlerKey, entry);
    const short = typeof definition.short === "string" ? definition.short.trim() : "";
    if (short.startsWith("-") && !short.startsWith("--")) claim(index.short, short.slice(1), entry);
  }
  return index;
}

/** Resolve one direct-caller key: a handler key, a case-sensitive short letter, or a long spelling. */
function resolveDeclaredOptionSpelling(
  index: DeclaredOptionSpellingIndex,
  spelling: string,
): DeclaredOptionSpelling | undefined {
  return (
    index.long.get(spelling) ??
    index.short.get(spelling.replace(/^-(?!-)/u, "")) ??
    index.long.get(toLooseOptionKey(spelling.replace(/^-{1,2}/u, "")))
  );
}

/**
 * Read `--no-verbose: true` (or `no-verbose`) as `verbose: false` for a declared
 * boolean flag, as Commander does on the CLI. A spelling that is itself
 * declared, or names no declared boolean, is left as it is.
 */
function resolveNegatedBooleanSpelling(
  index: DeclaredOptionSpellingIndex,
  spelling: string,
  value: unknown,
  commandPath: string,
): { spelling: string; value: unknown } {
  const negated = /^(?:--)?no-(.+)$/u.exec(spelling)?.[1];
  if (negated === undefined || resolveDeclaredOptionSpelling(index, spelling) !== undefined) {
    return { spelling, value };
  }
  const declared = resolveDeclaredOptionSpelling(index, negated);
  if (declared === undefined || resolveLooseOptionCoercionKind(declared.definition) !== "boolean") {
    return { spelling, value };
  }
  // A repeatable boolean inverts entry by entry, as --no-many --no-many gives [false, false] (Codex review round 10).
  if ((declared.definition.list === true || declared.definition.repeatable === true) && Array.isArray(value)) {
    return { spelling: negated, value: value.flat(Infinity).map((entry) => invertNegatedListEntry(spelling, declared.definition, entry, commandPath)) };
  }
  if (declared.definition.list === true && value !== undefined) {
    return { spelling: negated, value: invertNegatedListEntry(spelling, declared.definition, value, commandPath) };
  }
  // A negated spelling of a declared boolean names that flag, so a value it cannot invert ([] or "bogus")
  // is a value error, not an unknown option (CodeRabbit review); an undefined value stays an omission.
  return { spelling: negated, value: value === undefined ? value : invertNegatedBooleanEntry(spelling, declared.definition, value, commandPath) };
}

/**
 * The declared boolean a negated direct-caller spelling sets, under its handler key, with the value normalization
 * gives it (pm-2nwcgg). It reads the normalizer's own spelling index and boolean tokens (`true`, `1`, `false`, `0`
 * in any case, trimmed), so a negation through a declared short alias counts too, and the test harness's host
 * admission judges an invocation exactly as normalization applies it. A spelling that is not such a negation, or a
 * value normalization refuses (it refuses it again afterwards), yields undefined.
 */
export function resolveNegatedDeclaredBooleanOption(
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
  spelling: string,
  value: unknown,
): { key: string; value: unknown } | undefined {
  const index = indexDeclaredOptionSpellings(definitions);
  try {
    const resolved = resolveNegatedBooleanSpelling(index, spelling, value, "");
    if (resolved.spelling === spelling) return undefined;
    // The resolved spelling is the declared flag the negation names, so it is always in the index.
    const declared = resolveDeclaredOptionSpelling(index, resolved.spelling)!;
    // A list that keeps no entry once normalized (`[]`, `[" , "]`) is zero occurrences, so it sets nothing.
    const list = declared.definition.list === true || declared.definition.repeatable === true;
    if (list && !hasLooseListEntries(declared.definition, resolved.value)) return undefined;
    return { key: declared.handlerKey, value: resolved.value };
  } catch {
    return undefined;
  }
}

/**
 * Invert one entry of a negated list boolean token by token, keeping its raw shape (CodeRabbit review): a CSV
 * list's comma-delimited string stays a string with each segment inverted, so the canonical pipeline still
 * splits it, refuses a blank strict segment, and compares it against another spelling exactly as it would the
 * canonical value; a scalar stays a scalar (Codex review round 13). A repeatable keeps each occurrence atomic.
 */
function invertNegatedListEntry(
  spelling: string,
  definition: LooseCommandFlagDefinition,
  entry: unknown,
  commandPath: string,
): unknown {
  // A blank or nullish entry, or a blank segment, carries no token to invert: it passes through for the canonical
  // pipeline to judge (dropped, refused under strict validation, or counted as a missing required list) exactly as
  // under the canonical spelling (Codex review round 14).
  const invertToken = (token: string): string =>
    token.trim().length === 0 ? token : String(invertNegatedBooleanEntry(spelling, definition, token.trim(), commandPath));
  if (entry === null || entry === undefined) return entry;
  if (typeof entry !== "string") return invertNegatedBooleanEntry(spelling, definition, entry, commandPath);
  if (entry.trim().length === 0) return entry;
  if (definition.repeatable === true || !entry.includes(",")) return invertNegatedBooleanEntry(spelling, definition, entry, commandPath);
  return entry.split(",").map(invertToken).join(",");
}

/** Invert one boolean value under a negated spelling, refusing a value that is not a boolean token. */
function invertNegatedBooleanEntry(
  spelling: string,
  definition: LooseCommandFlagDefinition,
  value: unknown,
  commandPath: string,
): boolean {
  const flag = coerceLooseBooleanOptionValue(value);
  if (typeof flag === "boolean") return !flag;
  return refuseNegatedBooleanValue(spelling, definition, value, commandPath);
}

/** Refuse a value a negated boolean spelling cannot invert. */
function refuseNegatedBooleanValue(
  spelling: string,
  definition: LooseCommandFlagDefinition,
  value: unknown,
  commandPath: string,
): never {
  // A declaration with a handler key always renders a long or short label.
  const label = formatLooseOptionLabel(definition) as string;
  throw new PmCliError(
    `Option '${spelling}' for extension command '${commandPath}' negates ${label} and expects true, false, 1, or 0; received ${JSON.stringify(value)}.`,
    EXIT_CODE.USAGE,
    {
      code: "extension_flag_value_invalid",
      flag: label,
      required: `Pass ${label} as true or false, or '${spelling}' as true.`,
      why: `'${spelling}' is the negated spelling of the boolean ${label}, so only a boolean value can be inverted before the extension handler runs.`,
      nextSteps: [`Run pm contracts --command ${commandPath} --flags-only --json to read each flag's value contract.`],
    },
  );
}

/** Fold declared spellings into handler keys, refusing two spellings of one flag with different values. */
function foldDirectOptionSpellings(
  options: Record<string, unknown>,
  index: DeclaredOptionSpellingIndex,
  commandPath: string,
): Record<string, unknown> {
  const folded = Object.create(null) as Record<string, unknown>;
  const suppliedBy = new Map<string, string>();
  for (const [rawSpelling, rawValue] of Object.entries(options)) {
    const { spelling, value } = resolveNegatedBooleanSpelling(index, rawSpelling, rawValue, commandPath);
    const declared = resolveDeclaredOptionSpelling(index, spelling);
    if (declared === undefined) {
      folded[spelling] = value;
    } else if (value !== undefined) {
      const prior = suppliedBy.get(declared.handlerKey);
      if (prior === undefined) {
        suppliedBy.set(declared.handlerKey, spelling);
        folded[declared.handlerKey] = value;
      } else if (
        !isDeepStrictEqual(
          deliverDirectOptionValue(declared.definition, declared.handlerKey, folded[declared.handlerKey], index, commandPath),
          deliverDirectOptionValue(declared.definition, declared.handlerKey, value, index, commandPath),
        )
      ) {
        refuseConflictingOptionSpellings(declared.definition, declared.handlerKey, [prior, spelling], commandPath);
      }
    }
  }
  return folded;
}

/**
 * The value one spelling would deliver to the handler on its own, through the same declaration checks and shared
 * coercer the folded options take. Two spellings of one flag conflict only when they would deliver different
 * values (Greptile review: `[false]` and `false` are one list, `"true"` and `true` one boolean), and each spelling is
 * validated before either is discarded, so a second spelling never masks a strict refusal (Codex review round 16).
 * Whether a required flag has a value is judged later, with every other flag of the call (GH-1927).
 */
function deliverDirectOptionValue(
  definition: LooseCommandFlagDefinition,
  handlerKey: string,
  value: unknown,
  index: DeclaredOptionSpellingIndex,
  commandPath: string,
): unknown {
  const single = { [handlerKey]: value };
  refuseDirectDeclarationViolations(single, [{ ...definition, required: false }], commandPath);
  return coerceLooseCommandOptionsWithFlagDefinitions(single, [definition], recordDirectOptionOccurrences(single, index), commandPath)[handlerKey];
}

/** How an argv option token takes its value, as Commander parses it: `<value>`, `[value]`, or a switch. */
export type ArgvOptionArity = "required" | "optional" | "none";

/** An option a command registered with Commander: how it takes its value and the attribute it sets. */
export interface ArgvCommandOption {
  /** Value arity Commander applies to the option. */
  arity: ArgvOptionArity;
  /** Commander attribute the option sets, compared with a declaration's handler key. */
  key: string;
  /** Whether the option is variadic, so it keeps consuming following operands. */
  variadic?: boolean;
}

/**
 * One command's captured option tokens and the options its own parser
 * recognizes. Commander lets an ancestor consume its own options anywhere in
 * the argv after its name, so every command on the dispatch path is a scope.
 */
export interface ArgvOptionScope {
  /** Tokens the command's option parser received. */
  tokens: readonly string[];
  /** The Commander option that owns a spelling on this command, if any. */
  optionOf: (spelling: string) => ArgvCommandOption | undefined;
  /** Whether declared flags the command did not register with Commander are read too (the dispatched leaf). */
  includesLooseFlags: boolean;
  /** Whether a negative number is a value, which Commander allows when no numeric short option exists on the path. */
  negativeNumbersAreValues: boolean;
  /**
   * Where the command stops reading its own options, as Commander does for a
   * command with positional options (at a subcommand name before any other
   * unrecognized token) or pass-through options (at the first unrecognized
   * token). Absent: the command reads its options anywhere.
   */
  stop?: { atSubcommand: (token: string) => boolean; atFirstUnrecognized: boolean };
}

/** A declared flag spelling and the scalar flag it sets; list flags only lend their arity. */
interface DeclaredArgvSpelling {
  definition: LooseCommandFlagDefinition;
  handlerKey: string;
  kind: LooseOptionCoercionKind | null;
  arity: ArgvOptionArity;
  scalar: boolean;
}

/** A spelling the scan recognizes in one scope, and the declared scalar flag it sets, if any. */
interface ArgvSpellingEntry {
  arity: ArgvOptionArity;
  declared?: DeclaredArgvSpelling;
  /** True for a declared flag Commander did not register, which the loose parser reads instead. */
  loose?: true;
  /** True for a registered `--no-<flag>` that sets a declared boolean to false. */
  negates?: true;
  /** True for a registered variadic option. */
  variadic?: true;
}

/** Index declared long and short spellings; the first declaration of a spelling owns it. */
function indexDeclaredArgvSpellings(
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
): Map<string, DeclaredArgvSpelling> {
  const index = new Map<string, DeclaredArgvSpelling>();
  for (const definition of definitions) {
    const handlerKey = resolveCanonicalLooseOptionKey(definition);
    if (handlerKey === null) continue;
    const entry: DeclaredArgvSpelling = {
      definition,
      handlerKey,
      kind: resolveLooseOptionCoercionKind(definition),
      arity: resolveExtensionFlagValueContract(definition as Parameters<typeof resolveExtensionFlagValueContract>[0]).value_arity as ArgvOptionArity,
      scalar: definition.list !== true,
    };
    const spellings = [resolveExtensionLongFlagName(definition.long), typeof definition.short === "string" ? definition.short.trim() : ""];
    for (const spelling of spellings.filter((candidate): candidate is string => candidate?.startsWith("-") === true)) {
      if (!index.has(spelling)) index.set(spelling, entry);
    }
  }
  return index;
}

/**
 * Resolve a spelling in one scope. A spelling the command registered with
 * Commander follows Commander's arity and sets the declaration only when the
 * registered option sets the declaration's handler key: a core option that
 * owns a colliding short alias keeps it. A declared flag the command did not
 * register is read from the leaf's tokens only. `tracks` picks the
 * declarations the caller records: scalar flags for the spelling-conflict
 * check, repeatable switches for occurrence order (pm-g2zzus).
 */
function resolveArgvSpelling(
  scope: ArgvOptionScope,
  index: ReadonlyMap<string, DeclaredArgvSpelling>,
  spelling: string,
  tracks: (declared: DeclaredArgvSpelling) => boolean = isScalarArgvSpelling,
): ArgvSpellingEntry | undefined {
  const registered = scope.optionOf(spelling);
  const declared = index.get(spelling);
  const settable = declared !== undefined && tracks(declared) ? declared : undefined;
  if (registered !== undefined) {
    const base: ArgvSpellingEntry = { arity: registered.arity, ...(registered.variadic === true ? { variadic: true } : {}) };
    if (settable?.handlerKey === registered.key) return { ...base, declared: settable };
    if (declared !== undefined) return base;
    const negated = resolveRegisteredNegation(index, spelling, registered, tracks);
    return negated === undefined ? base : { ...base, declared: negated, negates: true };
  }
  if (!scope.includesLooseFlags || declared === undefined) return undefined;
  return settable === undefined ? { arity: declared.arity, loose: true } : { arity: declared.arity, declared: settable, loose: true };
}

/** Commander's test for a token that may be an option. */
function isArgvOptionToken(token: string): boolean {
  return token.length > 1 && token.startsWith("-");
}

/** Commander's negative-number operand form. */
const NEGATIVE_NUMBER_ARGV_TOKEN = /^-(\d+|\d*\.\d+)(e[+-]?\d+)?$/u;

/** Who reads an occurrence: Commander's own option parser, or the loose parser from the leaf's leftover tokens. */
type ArgvOccurrenceReader = "commander" | "loose";

/** One recognized option occurrence. */
type ArgvOccurrenceSink = (spelling: string, entry: ArgvSpellingEntry, value: unknown, reader: ArgvOccurrenceReader) => void;

/**
 * Walk one scope's tokens as Commander's parseOptions does: exact spellings
 * (a required value consumes the next token, an optional one a following
 * operand or negative number), short groups (`-vs closed`: switches continue
 * the group, a value-taking letter takes the rest or the next token),
 * `--long=value`, and the command's stop rule for positional or pass-through
 * options. A declared flag Commander did not register follows the loose
 * parser instead, which also delivers `--switch=<literal>` and `--no-<flag>`
 * to a declared boolean, so both count as occurrences.
 */
function scanArgvScope(
  scope: ArgvOptionScope,
  resolve: (spelling: string) => ArgvSpellingEntry | undefined,
  record: ArgvOccurrenceSink,
): void {
  const { tokens } = scope;
  let position = 0;
  let group: string | undefined;
  let unrecognizedSeen = false;
  let variadic = false;
  while (position < tokens.length || group !== undefined) {
    const token = group ?? tokens[position++]!;
    if (token === "--") return;
    // A variadic option keeps consuming operands and negative numbers.
    if (variadic && group === undefined && isArgvVariadicValue(scope, token)) continue;
    const step: ArgvScanStep = isArgvOptionToken(token) ? scanArgvOptionToken(scope, token, tokens[position], resolve, record) : { consumedByCommander: false, consumed: 0 };
    position += step.consumed;
    group = step.group;
    variadic = step.variadic === true;
    if (step.consumedByCommander) continue;
    if (stopsArgvScope(scope.stop, token, unrecognizedSeen)) return;
    unrecognizedSeen = true;
  }
}

/** The outcome of reading one token: whether Commander consumed it, the value token it consumed, the rest of a short group, and whether a variadic option is now active. */
interface ArgvScanStep {
  consumedByCommander: boolean;
  consumed: 0 | 1;
  group?: string;
  variadic?: boolean;
}

/** Whether a token is another value of an active variadic option: an operand or a negative number. */
function isArgvVariadicValue(scope: ArgvOptionScope, token: string): boolean {
  return !isArgvOptionToken(token) || (scope.negativeNumbersAreValues && NEGATIVE_NUMBER_ARGV_TOKEN.test(token));
}

/** Whether an unrecognized token ends the command's own options under its stop rule. */
function stopsArgvScope(stop: ArgvOptionScope["stop"], token: string, unrecognizedSeen: boolean): boolean {
  return stop !== undefined && (stop.atFirstUnrecognized || (!unrecognizedSeen && stop.atSubcommand(token)));
}

/** Read one option-like token: a loose occurrence, an exact registered spelling, a short group, or a long token. */
function scanArgvOptionToken(
  scope: ArgvOptionScope,
  token: string,
  next: string | undefined,
  resolve: (spelling: string) => ArgvSpellingEntry | undefined,
  record: ArgvOccurrenceSink,
): ArgvScanStep {
  // Loose occurrences are unknown options to Commander.
  const loose = readLooseArgvOccurrence(token, next, resolve);
  if (loose !== undefined) {
    record(loose.spelling, loose.entry, loose.value, "loose");
    return { consumedByCommander: false, consumed: loose.consumed };
  }
  const exact = resolve(token);
  if (exact !== undefined) {
    // A required value consumes the next token; an optional one a following operand or negative number.
    const takesNext =
      exact.arity === "required" ||
      (exact.arity === "optional" && next !== undefined && (!isArgvOptionToken(next) || (scope.negativeNumbersAreValues && NEGATIVE_NUMBER_ARGV_TOKEN.test(next))));
    record(token, exact, exact.negates === true ? false : takesNext ? next : true, "commander");
    return { consumedByCommander: true, consumed: takesNext ? 1 : 0, variadic: exact.variadic === true };
  }
  if (token[1] !== "-") return { consumed: 0, ...scanShortGroup(token, resolve, record) };
  return { consumedByCommander: scanLongToken(token, resolve, record, scope.includesLooseFlags ? record : () => undefined), consumed: 0 };
}

/**
 * Read one occurrence of a declared flag Commander did not register, with the
 * loose parser's grammar (parseLooseOptionToken): `--flag=value` and
 * `-f=value` attach, any flag takes the next token unless it starts with `-`,
 * `--no-<flag>` is false for a declared boolean, and there are no short groups.
 */
function readLooseArgvOccurrence(
  token: string,
  next: string | undefined,
  resolve: (spelling: string) => ArgvSpellingEntry | undefined,
): { spelling: string; entry: ArgvSpellingEntry; value: unknown; consumed: 0 | 1 } | undefined {
  const equals = token.indexOf("=");
  const spelling = equals > 1 ? token.slice(0, equals) : token;
  const entry = resolve(spelling);
  if (entry?.loose === true) {
    if (equals > 1) return { spelling, entry, value: token.slice(equals + 1), consumed: 0 };
    // The loose parser takes any following token that does not start with `-`, switch or not.
    const takesNext = next !== undefined && !next.startsWith("-");
    return takesNext ? { spelling, entry, value: next, consumed: 1 } : { spelling, entry, value: true, consumed: 0 };
  }
  const negated = equals < 0 && token.startsWith("--no-") ? resolve(`--${token.slice(5)}`) : undefined;
  return negated?.loose === true && negated.declared?.kind === "boolean" ? { spelling: token, entry: negated, value: false, consumed: 0 } : undefined;
}

/** Read a short group's first registered letter; the rest of the group follows a switch. */
function scanShortGroup(
  token: string,
  resolve: (spelling: string) => ArgvSpellingEntry | undefined,
  record: ArgvOccurrenceSink,
): { consumedByCommander: boolean; group?: string } {
  const spelling = token.slice(0, 2);
  const entry = token.length > 2 ? resolve(spelling) : undefined;
  // The loose parser reads `-vs` as one key, so only a registered letter starts a group.
  if (entry === undefined || entry.loose === true) return { consumedByCommander: false };
  if (entry.arity !== "none") {
    record(spelling, entry, token.slice(2), "commander");
    return { consumedByCommander: true };
  }
  record(spelling, entry, true, "commander");
  return { consumedByCommander: true, group: `-${token.slice(2)}` };
}

/**
 * Read `--long=value` for a registered option: Commander consumes it when the
 * option takes a value, so it is always recorded. Commander leaves
 * `--switch=<literal>` and `--no-<flag>` for a registered declared boolean
 * unparsed and the leaf's loose parser delivers them, so they go to
 * `recordUnparsed`, which is a no-op for an ancestor whose unparsed tokens
 * belong to its subcommand. Returns whether Commander consumed the token.
 */
function scanLongToken(
  token: string,
  resolve: (spelling: string) => ArgvSpellingEntry | undefined,
  record: ArgvOccurrenceSink,
  recordUnparsed: ArgvOccurrenceSink,
): boolean {
  const equals = token.indexOf("=");
  if (equals > 2) {
    const spelling = token.slice(0, equals);
    const entry = resolve(spelling);
    if (entry !== undefined && entry.arity !== "none") {
      record(spelling, entry, token.slice(equals + 1), "commander");
      return true;
    }
    if (entry?.declared?.kind === "boolean") recordUnparsed(spelling, entry, token.slice(equals + 1), "loose");
    return false;
  }
  const negated = token.startsWith("--no-") ? resolve(`--${token.slice(5)}`) : undefined;
  if (negated?.declared?.kind === "boolean") recordUnparsed(token, negated, false, "loose");
  return false;
}

/**
 * Refuse CLI argv that sets one declared scalar flag through two spellings
 * with different values (pm-wlxf8f), as direct callers are refused through
 * {@link normalizeDirectExtensionCommandOptions}. Commander keeps the last
 * value of an option whatever spelling supplied it, so `--status-filter open
 * -s closed` would otherwise run with one value and drop the other silently.
 * `scopes` are the commands on the dispatch path, each with the tokens its
 * own parser received, so an occurrence an ancestor consumed is still seen.
 * Values compare after the declared coercion, so `--count 1 -c 1` is
 * accepted; repeats of one spelling and list flags are not checked.
 */
export function refuseConflictingArgvOptionSpellings(
  scopes: readonly ArgvOptionScope[],
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
  commandPath: string,
): void {
  const index = indexDeclaredArgvSpellings(definitions);
  const latest = new Map<string, Map<string, unknown>>();
  for (const scope of scopes) {
    scanArgvScope(
      scope,
      (spelling) => resolveArgvSpelling(scope, index, spelling),
      (spelling, entry, value) => {
        if (entry.declared !== undefined) recordArgvSpellingValue(latest, entry.declared, spelling, value, commandPath);
      },
    );
  }
}

/** Record one spelling's coerced value, refusing it when another spelling of the same flag holds a different value. */
function recordArgvSpellingValue(
  latest: Map<string, Map<string, unknown>>,
  declared: DeclaredArgvSpelling,
  spelling: string,
  value: unknown,
  commandPath: string,
): void {
  const { definition, handlerKey, kind } = declared;
  const coerced = kind ? coerceLooseOptionValue(value, kind) : value;
  const spellings = latest.get(handlerKey) ?? new Map<string, unknown>();
  const conflicting = [...spellings].find(([other, otherValue]) => other !== spelling && !isDeepStrictEqual(otherValue, coerced));
  if (conflicting !== undefined) {
    refuseConflictingOptionSpellings(definition, handlerKey, [conflicting[0], spelling], commandPath);
  }
  spellings.set(spelling, coerced);
  latest.set(handlerKey, spellings);
}

/** A registered `--no-<flag>` (a core option an extension augments) that sets a tracked declared boolean's own attribute. */
function resolveRegisteredNegation(
  index: ReadonlyMap<string, DeclaredArgvSpelling>,
  spelling: string,
  registered: ArgvCommandOption,
  tracks: (declared: DeclaredArgvSpelling) => boolean,
): DeclaredArgvSpelling | undefined {
  const positive = spelling.startsWith("--no-") ? index.get(`--${spelling.slice(5)}`) : undefined;
  return positive !== undefined && tracks(positive) && positive.kind === "boolean" && positive.handlerKey === registered.key ? positive : undefined;
}

/** The declarations the spelling-conflict check records: scalar flags. */
function isScalarArgvSpelling(declared: DeclaredArgvSpelling): boolean {
  return declared.scalar;
}

/** A repeatable value-less boolean switch, whose occurrences Commander and the loose parser split between them. */
function isRepeatableSwitchArgvSpelling(declared: DeclaredArgvSpelling): boolean {
  return !declared.scalar && declared.kind === "boolean" && declared.arity === "none";
}

/**
 * Reorder the recorded occurrences of every declared repeatable boolean switch
 * into argv order (pm-g2zzus). Commander registers such a switch without a
 * value, so it accumulates each bare `--many` while `--many=false` and
 * `--no-many` reach only the loose parser; the coercer used to keep the loose
 * occurrences alone whenever any existed, dropping the bare ones. The scan
 * that resolves spelling conflicts walks each scope's tokens with Commander's
 * grammar and reports, in argv order, which occurrences Commander consumed and
 * where a loose occurrence sits; a token another option consumed is never
 * counted. Values stay with their reader: Commander's bare occurrences come
 * from the scan, and every loose occurrence keeps the loose parser's own
 * value, which reads the leftover tokens after Commander removed its own (so
 * `--Many --source x false` keeps `false`) and folds spellings Commander did
 * not register (`--Many=false` is `many`). Only the keys the coercer reads for
 * a switch move, so another declaration's key (`--s` beside a switch aliased
 * `-S`) keeps its occurrences. When the scan and the loose parser disagree on
 * how many loose occurrences there are, every value is kept, loose ones first.
 * A switch with no loose occurrence keeps Commander's accumulated value, which
 * a preflight override may have rewritten. Returns `occurrenceSource`
 * unchanged when Commander consumed no repeatable switch occurrence.
 */
export function orderArgvRepeatableSwitchOccurrences(
  occurrenceSource: Record<string, unknown>,
  scopes: readonly ArgvOptionScope[],
  definitions: ReadonlyArray<LooseCommandFlagDefinition>,
): Record<string, unknown> {
  const index = indexDeclaredArgvSpellings(definitions);
  const switches = [...new Set(index.values())].filter(isRepeatableSwitchArgvSpelling);
  if (switches.length === 0) return occurrenceSource;
  const canonicalKeys = collectCanonicalLooseOptionKeys(definitions);
  const keysOf = (declared: DeclaredArgvSpelling): string[] =>
    collectOwnedLooseOptionKeys(declared.definition, canonicalKeys);
  // The first declaration of a folded key owns it, as the first declaration of a spelling does.
  const foldedKeys = new Map([...switches].reverse().flatMap((declared) => keysOf(declared).map((key) => [key, declared] as const)));
  // Per switch, in argv order: Commander's value, or null for the slot of a loose occurrence.
  const sequences = new Map<DeclaredArgvSpelling, Array<{ value: unknown } | null>>();
  for (const scope of scopes) {
    scanArgvScope(
      scope,
      (spelling) => resolveArgvSpelling(scope, index, spelling, isRepeatableSwitchArgvSpelling) ?? resolveFoldedSwitchSpelling(scope, foldedKeys, spelling),
      (_spelling, entry, value, reader) => {
        if (entry.declared === undefined) return;
        const sequence = sequences.get(entry.declared) ?? [];
        sequence.push(reader === "commander" ? { value } : null);
        sequences.set(entry.declared, sequence);
      },
    );
  }
  const reordered = [...sequences].filter(([, sequence]) => sequence.some((slot) => slot !== null));
  if (reordered.length === 0) return occurrenceSource;
  let occurrences = (occurrenceSource as LooseOptionsWithOccurrences)[LOOSE_OPTION_OCCURRENCES] ?? [];
  for (const [declared, sequence] of reordered) {
    const keys = new Set(keysOf(declared));
    const loose = occurrences.filter(({ key }) => keys.has(key));
    // Without a loose occurrence Commander's accumulated value is already complete and ordered, and it is the
    // value a preflight override may have rewritten, so it stays the source.
    if (loose.length === 0) continue;
    const commander = (slot: { value: unknown }): ParsedLooseOptionToken => ({ consumed: 0, key: declared.handlerKey, value: slot.value });
    let next = 0;
    const merged = sequence.filter((slot) => slot === null).length === loose.length
      ? sequence.map((slot) => (slot === null ? loose[next++]! : commander(slot)))
      : [...loose, ...sequence.filter((slot) => slot !== null).map(commander)];
    occurrences = [...occurrences.filter(({ key }) => !keys.has(key)), ...merged];
  }
  const ordered = Object.assign(Object.create(null) as LooseOptionsWithOccurrences, occurrenceSource);
  Object.defineProperty(ordered, LOOSE_OPTION_OCCURRENCES, { value: occurrences });
  return ordered;
}

/**
 * A leaf spelling Commander did not register that the loose parser folds onto
 * a repeatable switch's key. Registered spellings never reach it: the shared
 * resolver answers them first. A single-dash token whose first letter is a
 * registered short option stays on the short group path, where Commander
 * splits `-mm` into two `-m` occurrences; without one (`-many=false`) it is a
 * loose occurrence like a long spelling.
 */
function resolveFoldedSwitchSpelling(
  scope: ArgvOptionScope,
  foldedKeys: ReadonlyMap<string, DeclaredArgvSpelling>,
  spelling: string,
): ArgvSpellingEntry | undefined {
  const shortGroup = !spelling.startsWith("--") && scope.optionOf(spelling.slice(0, 2)) !== undefined;
  if (!scope.includesLooseFlags || shortGroup) return undefined;
  const declared = foldedKeys.get(toLooseOptionKey(spelling.replace(/^-+/u, "")));
  return declared === undefined ? undefined : { arity: declared.arity, declared, loose: true };
}
