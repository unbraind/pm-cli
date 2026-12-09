/**
 * @module cli/runtime/strict-create-clear-retry
 *
 * Turns the strict-create refusal for a cleared required scalar (GH-1838) into
 * the caller's own invocation with a placeholder value for each cleared option.
 * Each clear is replaced where it was typed, token for token: a legacy
 * `none`/`null` operand becomes the placeholder, and an `--unset <field>` that
 * named only that field becomes `<flag> <placeholder>`. Nothing is removed or
 * appended, so every other token keeps the meaning the parser gave it (an
 * optional-value flag still reads the same positional title). When a clear is
 * not visible exactly once in the argv (a template's unset, a stdin document,
 * a repeated clear), or editing it could change another field's clear (a
 * comma list, which may also name a schema field), no retry is offered; the
 * typed recovery still names the missing options.
 */
import type { PmCliErrorRecoveryPayload } from "../../sdk/runtime-primitives.js";
import { canonicalizeCommandOptionKey } from "../../sdk/runtime-primitives.js";
import { parseBootstrapCommandName } from "../../sdk/cli-bootstrap.js";
import { GLOBAL_FLAG_CONTRACTS, resolveSubcommandFlagContractsForCommand } from "../../sdk/cli-contracts/flag-contracts.js";
import { enrichCliFlagInvocationContracts } from "../../sdk/flag-invocation-contracts.js";
import { isLegacyNoneToken } from "../../sdk/lifecycle/legacy-none-tokens.js";
import { resolveCreateCoreUnsetField } from "../../sdk/lifecycle/shared-unset-fields.js";
import { STRICT_REQUIRED_SCALAR_CLEARED_REASON } from "../../sdk/lifecycle/strict-create-clear-refusal.js";
import { renderPmCommand } from "../argv-utils.js";

/** Refusal reason whose retry this module owns: message-text inference must never rebuild one it withheld. */
export const STRICT_CREATE_CLEAR_REFUSAL_REASON = STRICT_REQUIRED_SCALAR_CLEARED_REASON;

const VALUE_PLACEHOLDER = "<value>";

/** Options whose input the argv does not show: a template's unset or a stdin document can clear a field too. */
const HIDDEN_INPUT_FLAGS = new Set(["--template", "--stdin-json"]);

type FlagArity = "none" | "required" | "optional";

/** One option token of the invocation: where it sits, how it was spelled, and the value it took. */
interface OptionToken {
  index: number;
  spelling: string;
  attached: boolean;
  value: string | undefined;
  /** Tokens the option occupies: 2 when it took the next token as its value. */
  width: 1 | 2;
}

/** Value arity of every global and create flag spelling (long, alias and short), from the invocation contracts the parity gate checks against the parser. */
function createFlagArities(): Map<string, FlagArity> {
  const rows = [
    ...enrichCliFlagInvocationContracts("", GLOBAL_FLAG_CONTRACTS),
    ...enrichCliFlagInvocationContracts("create", resolveSubcommandFlagContractsForCommand("create")),
  ];
  return new Map(
    rows.flatMap((row) => {
      const arity: FlagArity = !row.takes_value ? "none" : row.value_required ? "required" : "optional";
      return [row.flag, ...(row.aliases ?? []), ...(row.short === undefined ? [] : [row.short])].map((flag) => [flag, arity] as const);
    }),
  );
}

/**
 * Read the option at `index` the way the parser does: an attached value
 * (`--flag=value`) belongs to a value-taking flag, a required value is the
 * next token whatever it looks like, and an optional one only when it does
 * not look like an option. Undefined for a flag whose arity is unknown, since
 * its value could be anything that follows.
 */
function readOptionToken(argv: readonly string[], index: number, arities: ReadonlyMap<string, FlagArity>): OptionToken | undefined {
  const token = argv[index]!;
  const separator = token.startsWith("--") ? token.indexOf("=") : -1;
  if (separator > 0) {
    const spelling = token.slice(0, separator);
    const arity = arities.get(spelling);
    return arity === undefined || arity === "none" ? undefined : { index, spelling, attached: true, value: token.slice(separator + 1), width: 1 };
  }
  const arity = arities.get(token);
  if (arity === undefined) return undefined;
  const next = argv[index + 1];
  const takesNext = arity === "required" || (arity === "optional" && next !== undefined && !next.startsWith("-"));
  return takesNext ? { index, spelling: token, attached: false, value: next, width: 2 } : { index, spelling: token, attached: false, value: undefined, width: 1 };
}

/** Read every option token before a bare `--`, which ends the options. */
function scanCreateOptionTokens(argv: readonly string[]): OptionToken[] | undefined {
  const arities = createFlagArities();
  const tokens: OptionToken[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--") break;
    if (!token.startsWith("-") || token === "-") continue;
    const option = readOptionToken(argv, index, arities);
    if (option === undefined) return undefined;
    tokens.push(option);
    index += option.width - 1;
  }
  return tokens;
}

/** Map each missing flag to the create option key it sets; undefined when one names no create option. */
function resolveClearedKeys(missingFlags: readonly string[]): Map<string, string> | undefined {
  const clearedKeys = new Map<string, string>();
  for (const flag of missingFlags) {
    const key = canonicalizeCommandOptionKey("create", flag);
    if (key === undefined) return undefined;
    clearedKeys.set(key, flag);
  }
  return clearedKeys;
}

/** A clear the argv shows: the token that typed it and the option key it cleared. */
interface VisibleClear {
  token: OptionToken;
  key: string;
}

/**
 * The clear one option token types for a cleared option, if any. A
 * legacy-none value on the option's own flag is one; so is an `--unset` whose
 * whole value is one core field. `null` marks a token that touches a cleared
 * option in a way an in-place edit cannot repair: a concrete value, or a comma
 * list, which may name a schema field whose own name holds a comma.
 */
function visibleClear(token: OptionToken, clearedKeys: ReadonlyMap<string, string>): VisibleClear | null | undefined {
  if (token.spelling === "--unset") {
    if (token.value === undefined) return null;
    const definition = resolveCreateCoreUnsetField(token.value);
    if (definition !== undefined) return clearedKeys.has(definition.optionKey) ? { token, key: definition.optionKey } : undefined;
    const touches = token.value.split(",").some((entry) => {
      const key = resolveCreateCoreUnsetField(entry)?.optionKey;
      return key !== undefined && clearedKeys.has(key);
    });
    return touches ? null : undefined;
  }
  const key = canonicalizeCommandOptionKey("create", token.spelling);
  if (key === undefined || !clearedKeys.has(key)) return undefined;
  return token.value !== undefined && isLegacyNoneToken(token.value) ? { token, key } : null;
}

/**
 * Locate exactly one visible clear per cleared option. Undefined when the argv
 * reads input it does not show, a token touches a cleared option ambiguously,
 * or an option's clear is missing or typed more than once.
 */
function locateClears(tokens: readonly OptionToken[], clearedKeys: ReadonlyMap<string, string>): VisibleClear[] | undefined {
  if (tokens.some((token) => HIDDEN_INPUT_FLAGS.has(token.spelling))) return undefined;
  const clears: VisibleClear[] = [];
  for (const token of tokens) {
    const clear = visibleClear(token, clearedKeys);
    if (clear === null) return undefined;
    if (clear !== undefined) clears.push(clear);
  }
  const keys = clears.map((clear) => clear.key);
  return new Set(keys).size === keys.length && keys.length === clearedKeys.size ? clears : undefined;
}

/** Replace one clear with the option and its placeholder, occupying the same tokens. */
function replaceClear(rebuilt: string[], { token, key }: VisibleClear, clearedKeys: ReadonlyMap<string, string>): void {
  const flag = token.spelling === "--unset" ? clearedKeys.get(key)! : token.spelling;
  if (token.attached) {
    rebuilt[token.index] = `${flag}=${VALUE_PLACEHOLDER}`;
  } else {
    rebuilt[token.index] = flag;
    rebuilt[token.index + 1] = VALUE_PLACEHOLDER;
  }
}

/** Rebuild a create invocation with each cleared option's clear replaced in place; undefined when that cannot be done safely. */
function rebuildCreateInvocation(argv: readonly string[], missingFlags: readonly string[]): string[] | undefined {
  const clearedKeys = parseBootstrapCommandName([...argv]) === "create" ? resolveClearedKeys(missingFlags) : undefined;
  const tokens = clearedKeys === undefined ? undefined : scanCreateOptionTokens(argv);
  const clears = tokens === undefined ? undefined : locateClears(tokens, clearedKeys!);
  if (clears === undefined) return undefined;
  const rebuilt = [...argv];
  for (const clear of clears) replaceClear(rebuilt, clear, clearedKeys!);
  return rebuilt;
}

/**
 * Give the strict-create cleared-scalar refusal a retry built from the
 * caller's invocation. `scopePrefix` is the tracker selection the invocation
 * did not spell itself (an environment-selected tracker), prepended so the
 * retry creates the item in the same tracker wherever it runs; null means that
 * selection cannot be made binding, so no retry is offered. Any other refusal's
 * recovery is returned unchanged.
 */
export function repairStrictCreateClearRecovery(
  argv: readonly string[],
  reason: string | undefined,
  recovery: PmCliErrorRecoveryPayload | undefined,
  scopePrefix: readonly string[] | null = [],
): PmCliErrorRecoveryPayload | undefined {
  if (reason !== STRICT_CREATE_CLEAR_REFUSAL_REASON || recovery?.missing === undefined || recovery.missing.length === 0) return recovery;
  const rebuilt = scopePrefix === null ? undefined : rebuildCreateInvocation(argv, recovery.missing);
  if (rebuilt === undefined) return recovery;
  const retry = [...scopePrefix!, ...rebuilt];
  return { ...recovery, suggested_retry: renderPmCommand(retry), suggested_retry_args: retry };
}
