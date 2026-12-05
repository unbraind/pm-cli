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
import { PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS } from "../../sdk/errors.js";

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
  /** Shared or cyclic references map to one redacted copy, so no alias keeps the raw value. */
  copies: Map<object, unknown>;
  changed: boolean;
  /** This module's own credential steps for the guidance being redacted, left intact and never repeated. */
  ownSteps: ReadonlySet<string>;
}

/**
 * The members of `details` whose own field names are published contract
 * names (GH-1816), as sets. Under `details.secret_guard` a client reads
 * `findings[n].location` by name, so a secret that spells `location`, or
 * part of `secret_guard`, must not rename those fields. Only the names are
 * kept: they are constants from a frozen table, while every value under them
 * is redacted like any other producer text, whoever produced it.
 */
const DETAIL_CONTRACT_FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS).map(([member, fields]) => [member, new Set(fields)]),
);

/**
 * Which producer keys keep their names at one place: none, the contract
 * members of a `details` dictionary itself (`root`), or the field names of
 * the contract member the place lies under.
 */
type DetailContract = ReadonlySet<string> | "root" | undefined;

/** Whether a producer key is a contract name where it stands. */
function keepsContractName(contract: DetailContract, key: string): boolean {
  return contract === "root" ? DETAIL_CONTRACT_FIELDS.has(key) : contract?.has(key) === true;
}

/** The contract of a child: a `details` dictionary opens one, a contract member names its fields, and those hold at any depth under it. */
function childContract(position: Position, contract: DetailContract, key: string): DetailContract {
  if (position !== "producer") return key === "details" ? "root" : undefined;
  return contract === "root" ? DETAIL_CONTRACT_FIELDS.get(key) : contract;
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

function redactString(value: string, pass: RedactionPass, tokenField: boolean): string {
  // A whole argv token loses its userinfo even when it contains whitespace; the
  // fragment rule then also catches a token a producer cut before its `@`.
  const redacted = redactUrlCredentialsInText(tokenField ? redactUrlCredentialsInToken(value) : value);
  if (redacted !== value) pass.changed = true;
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
  if (typeof value === "string" && pass.ownSteps.has(value)) return value;
  if (typeof value === "string") return redactString(value, pass, tokenField);
  if (typeof value !== "object" || value === null) return value;
  const existing = pass.copies.get(value);
  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    pass.copies.set(value, copy);
    for (const entry of value) copy.push(redactValue(entry, pass, tokenField, position, contract));
    return copy;
  }
  const copy: Record<string, unknown> = {};
  pass.copies.set(value, copy);
  for (const [key, entry] of Object.entries(value)) {
    if (isVerbatimSchemaEntry(position, key, entry)) {
      copy[key] = entry;
      continue;
    }
    const safeKey = position === "producer" && !keepsContractName(contract, key) ? redactKey(key, copy, pass) : key;
    const tokens = tokenField || ARGV_TOKEN_FIELDS.has(key);
    copy[safeKey] = redactValue(entry, pass, tokens, childPosition(position, key), childContract(position, contract, key));
  }
  return copy;
}

type RecoveryShape = { suggested_retry?: string; suggested_retry_args?: string[] };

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
  T extends { recovery?: RecoveryShape; nextSteps?: string[]; urlCredentialsRejected?: { source: string } },
>(guidance: T): T {
  const rejected = guidance.urlCredentialsRejected;
  const leadingStep = rejected === undefined ? RESTORE_CREDENTIALS_STEP : rejectedCredentialsStep(rejected.source);
  const ownSteps = new Set([RESTORE_CREDENTIALS_STEP, leadingStep]);
  const pass: RedactionPass = { copies: new Map(), changed: false, ownSteps };
  const safe = redactValue(guidance, pass, false, "schema") as T;
  if (!pass.changed && !invocationCarriesUrlCredentials()) return guidance;
  if (safe.recovery) safe.recovery = { ...safe.recovery, suggested_retry: undefined, suggested_retry_args: undefined };
  // First, so a bounded rendering that drops trailing steps keeps it.
  const steps = (safe.nextSteps ?? []).filter((step) => !ownSteps.has(step));
  safe.nextSteps = [leadingStep, ...steps];
  return safe;
}
