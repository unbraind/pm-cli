/**
 * @module cli/runtime/strict-create-clear-retry
 *
 * Turns the strict-create refusal for a cleared required scalar (GH-1838) into
 * the caller's own invocation with a placeholder value for each cleared option.
 * The clear is removed where it was typed: a legacy `none`/`null` operand
 * becomes the placeholder, and an `--unset` entry naming the option is dropped
 * (the whole token when it named nothing else). Every other token stays where
 * it was, so the retry keeps the caller's tracker, output controls and values.
 * When the argv cannot be read token by token, or the clear may come from
 * input the argv does not show, no retry is offered; the typed recovery still
 * names the missing options and the progressive route.
 */
import type { PmCliErrorRecoveryPayload } from "../../sdk/runtime-primitives.js";
import { canonicalizeCommandOptionKey } from "../../sdk/runtime-primitives.js";
import { parseBootstrapCommandName } from "../../sdk/cli-bootstrap.js";
import { GLOBAL_FLAG_CONTRACTS, resolveSubcommandFlagContractsForCommand } from "../../sdk/cli-contracts/flag-contracts.js";
import { enrichCliFlagInvocationContracts } from "../../sdk/flag-invocation-contracts.js";
import { isLegacyNoneToken } from "../../sdk/lifecycle/legacy-none-tokens.js";
import { expandUnsetFieldTokens, resolveCreateCoreUnsetField } from "../../sdk/lifecycle/shared-unset-fields.js";
import { STRICT_REQUIRED_SCALAR_CLEARED_REASON } from "../../sdk/lifecycle/strict-create-clear-refusal.js";
import { renderPmCommand } from "../argv-utils.js";

/** Refusal reason whose retry this module owns: message-text inference must never rebuild one it withheld. */
export const STRICT_CREATE_CLEAR_REFUSAL_REASON = STRICT_REQUIRED_SCALAR_CLEARED_REASON;

const VALUE_PLACEHOLDER = "<value>";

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

/** Value arity of every global and create flag spelling, from the invocation contracts the parity gate checks against the parser. */
function createFlagArities(): Map<string, FlagArity> {
  const rows = [
    ...enrichCliFlagInvocationContracts("", GLOBAL_FLAG_CONTRACTS),
    ...enrichCliFlagInvocationContracts("create", resolveSubcommandFlagContractsForCommand("create")),
  ];
  return new Map(
    rows.flatMap((row) => {
      const arity: FlagArity = !row.takes_value ? "none" : row.value_required ? "required" : "optional";
      return [row.flag, ...(row.aliases ?? [])].map((flag) => [flag, arity] as const);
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

/** Read every option token before a bare `--`, which ends the options; `end` is where any added option goes. */
function scanCreateOptionTokens(argv: readonly string[]): { tokens: OptionToken[]; end: number } | undefined {
  const arities = createFlagArities();
  const tokens: OptionToken[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--") return { tokens, end: index };
    if (!token.startsWith("-") || token === "-") continue;
    const option = readOptionToken(argv, index, arities);
    if (option === undefined) return undefined;
    tokens.push(option);
    index += option.width - 1;
  }
  return { tokens, end: argv.length };
}

/**
 * The `--unset` value without its entries for cleared options: unchanged when
 * it names none of them, empty when it names nothing else. Entries split the
 * way create splits them. Undefined when an entry is not one of create's own
 * fields (a schema field needs the tracker's registry), so an edit could not
 * be checked against what create cleared.
 */
function withoutClearedUnsetEntries(value: string, clearedKeys: ReadonlyMap<string, string>): string | undefined {
  const entries = expandUnsetFieldTokens([value], (entry) => resolveCreateCoreUnsetField(entry) !== undefined);
  const kept: string[] = [];
  for (const entry of entries) {
    const definition = resolveCreateCoreUnsetField(entry);
    if (definition === undefined) return undefined;
    if (!clearedKeys.has(definition.optionKey)) kept.push(entry);
  }
  return kept.length === entries.length ? value : kept.join(",");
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

/** Drop the cleared options' entries from one `--unset` token in place (the whole token when nothing else is left); false when it cannot be edited safely. */
function editUnsetToken(rebuilt: Array<string | undefined>, token: OptionToken, clearedKeys: ReadonlyMap<string, string>): boolean {
  const kept = token.value === undefined ? undefined : withoutClearedUnsetEntries(token.value, clearedKeys);
  if (kept === undefined) return false;
  if (kept === token.value) return true;
  const valueIndex = token.index + token.width - 1;
  if (kept.length > 0) {
    rebuilt[valueIndex] = token.attached ? `--unset=${kept}` : kept;
  } else {
    rebuilt[token.index] = undefined;
    rebuilt[valueIndex] = undefined;
  }
  return true;
}

/**
 * Replace a cleared option's legacy-none value with the placeholder in place,
 * recording the option as supplied. False when the value is not a plain clear
 * or the option appears more than once, so which value the parser kept is not
 * the one this edit would change.
 */
function editClearedValueToken(rebuilt: Array<string | undefined>, token: OptionToken, key: string, supplied: Set<string>): boolean {
  if (token.value === undefined || !isLegacyNoneToken(token.value) || supplied.has(key)) return false;
  supplied.add(key);
  rebuilt[token.index + token.width - 1] = token.attached ? `${token.spelling}=${VALUE_PLACEHOLDER}` : VALUE_PLACEHOLDER;
  return true;
}

/**
 * Rebuild the invocation with every cleared option given a placeholder: its
 * legacy-none operand is replaced, its `--unset` entries are removed, and an
 * option the argv did not spell is added before any `--`. Undefined when the
 * argv is not a create invocation, cannot be scanned, reads a document from
 * stdin, or spells a cleared option in a way that is not a plain clear.
 */
function rebuildCreateInvocation(argv: readonly string[], missingFlags: readonly string[]): string[] | undefined {
  const clearedKeys = parseBootstrapCommandName([...argv]) === "create" ? resolveClearedKeys(missingFlags) : undefined;
  const scan = clearedKeys === undefined ? undefined : scanCreateOptionTokens(argv);
  // A stdin document can carry the clear itself, which an argv edit cannot remove.
  if (clearedKeys === undefined || scan === undefined || scan.tokens.some((token) => token.spelling === "--stdin-json")) return undefined;
  const rebuilt: Array<string | undefined> = [...argv];
  const supplied = new Set<string>();
  for (const token of scan.tokens) {
    const key = token.spelling === "--unset" ? undefined : canonicalizeCommandOptionKey("create", token.spelling);
    const edited =
      token.spelling === "--unset"
        ? editUnsetToken(rebuilt, token, clearedKeys)
        : key === undefined || !clearedKeys.has(key) || editClearedValueToken(rebuilt, token, key, supplied);
    if (!edited) return undefined;
  }
  const added = [...clearedKeys].filter(([key]) => !supplied.has(key)).flatMap(([, flag]) => [flag, VALUE_PLACEHOLDER]);
  const present = (token: string | undefined): token is string => token !== undefined;
  return [...rebuilt.slice(0, scan.end).filter(present), ...added, ...rebuilt.slice(scan.end).filter(present)];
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
