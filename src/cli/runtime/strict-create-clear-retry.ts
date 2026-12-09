/**
 * @module cli/runtime/strict-create-clear-retry
 *
 * Turns the strict-create refusal for a cleared required scalar (GH-1838) into
 * the caller's own invocation with a placeholder value for each cleared option.
 * Each clear is replaced where it was typed: a legacy `none`/`null` operand
 * becomes the placeholder, and an `--unset <field>` that named only that field
 * becomes the attached `<flag>=<placeholder>`. Nothing else moves, and an
 * attached value never takes a following token, so every other token keeps the
 * meaning the parser gave it (a positional title stays the title, even after a
 * variadic option such as `--tags`). No retry is offered when the replay could
 * not reproduce the invocation or its edit is ambiguous: a clear that is not
 * visible exactly once (a template's unset, a repeated clear), input read from
 * stdin, an option value that looks like an option (the parser may hand it to
 * a global option first), an `--unset` of a global option such as `--author`
 * (the replacement would leave the create options), an `--unset` whose
 * value is not exactly one core field (a schema field may store the cleared
 * value under another name, or hold a comma in its own name), or an argument
 * that already holds the `<value>` placeholder. A retry whose
 * copyable line could not replay every byte (a control character, or cmd.exe
 * quoting on Windows) keeps only `suggested_retry_args`. The typed recovery still names the missing options.
 */
import type { PmCliErrorRecoveryPayload } from "../../sdk/runtime-primitives.js";
import { canonicalizeCommandOptionKey, isLegacyNoneToken, STRICT_REQUIRED_SCALAR_CLEARED_REASON } from "../../sdk/runtime-primitives.js";
import { parseBootstrapCommandName } from "../../sdk/cli-bootstrap.js";
import { GLOBAL_FLAG_CONTRACTS, resolveSubcommandFlagContractsForCommand } from "../../sdk/cli-contracts/flag-contracts.js";
import { enrichCliFlagInvocationContracts } from "../../sdk/flag-invocation-contracts.js";
import { resolveCreateCoreUnsetField } from "../../sdk/lifecycle/shared-unset-fields.js";
import { isCopyableRetryArgv, renderPmCommand } from "../argv-utils.js";

/** Refusal reason whose retry this module owns: message-text inference must never rebuild one it withheld. */
export const STRICT_CREATE_CLEAR_REFUSAL_REASON = STRICT_REQUIRED_SCALAR_CLEARED_REASON;

const VALUE_PLACEHOLDER = "<value>";

/** A template's unset can clear a field the argv does not show. */
const TEMPLATE_FLAG = "--template";

/** The operand that makes a stdin-capable option read stdin. */
const STDIN_OPERAND = "-";

type FlagArity = "none" | "required" | "optional";

/** How each flag spelling parses: its value arity, and whether it can read stdin. */
interface FlagGrammar {
  arity: FlagArity;
  readsStdin: boolean;
  /** A program-level option, which the parser takes out of the argv before the create options are read. */
  global: boolean;
}

/** One option token of the invocation: where it sits, how it was spelled, and the value it took. */
interface OptionToken {
  index: number;
  spelling: string;
  attached: boolean;
  value: string | undefined;
  /** Tokens the option occupies: 2 when it took the next token as its value. */
  width: 1 | 2;
}

/** Arity and stdin capability of every global and create flag spelling (long, alias and short), from the invocation contracts the parity gate checks against the parser. */
function createFlagGrammar(): Map<string, FlagGrammar> {
  const globals = new Set(GLOBAL_FLAG_CONTRACTS.map((row) => row.flag));
  const rows = [
    ...enrichCliFlagInvocationContracts("", GLOBAL_FLAG_CONTRACTS),
    ...enrichCliFlagInvocationContracts("create", resolveSubcommandFlagContractsForCommand("create")),
  ];
  return new Map(
    rows.flatMap((row) => {
      const grammar: FlagGrammar = {
        arity: !row.takes_value ? "none" : row.value_required ? "required" : "optional",
        readsStdin: row.input_sources.includes("stdin"),
        global: globals.has(row.flag),
      };
      return [row.flag, ...(row.aliases ?? []), ...(row.short === undefined ? [] : [row.short])].map((flag) => [flag, grammar] as const);
    }),
  );
}

/**
 * Read the option at `index` the way the parser does: an attached value
 * (`--flag=value`) belongs to a value-taking flag, a required value is the
 * next token whatever it looks like, and an optional one only when it does
 * not look like an option. Undefined for a flag whose grammar is unknown, since
 * its value could be anything that follows.
 */
function readOptionToken(argv: readonly string[], index: number, grammar: ReadonlyMap<string, FlagGrammar>): OptionToken | undefined {
  const token = argv[index]!;
  const separator = token.startsWith("--") ? token.indexOf("=") : -1;
  if (separator > 0) {
    const spelling = token.slice(0, separator);
    const arity = grammar.get(spelling)?.arity;
    return arity === undefined || arity === "none" ? undefined : { index, spelling, attached: true, value: token.slice(separator + 1), width: 1 };
  }
  const arity = grammar.get(token)?.arity;
  if (arity === undefined) return undefined;
  const next = argv[index + 1];
  const takesNext = arity === "required" || (arity === "optional" && next !== undefined && !next.startsWith("-"));
  return takesNext ? { index, spelling: token, attached: false, value: next, width: 2 } : { index, spelling: token, attached: false, value: undefined, width: 1 };
}

/**
 * Whether the replay could not reproduce this option: it reads stdin (a stdin
 * switch, or any option given `-`), names a template, or takes a
 * separate value that looks like an option, which the parser may give to a
 * global option before the create options are read.
 */
function isUnreplayableOption(option: OptionToken, grammar: FlagGrammar): boolean {
  if (option.spelling === TEMPLATE_FLAG) return true;
  // A stdin switch, or `-` for any option: input resolvers trim the operand (a padded " - " reads stdin too),
  // and the invocation contracts do not list every stdin reader (`--file -` reads a file list from stdin).
  if ((grammar.readsStdin && grammar.arity === "none") || option.value?.trim() === STDIN_OPERAND) return true;
  return !option.attached && option.value !== undefined && option.value.length > 1 && option.value.startsWith("-");
}

/** Read every option token before a bare `--`, which ends the options; undefined when one cannot be read or replayed. */
function scanCreateOptionTokens(argv: readonly string[], grammar: ReadonlyMap<string, FlagGrammar>): OptionToken[] | undefined {
  const tokens: OptionToken[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--") break;
    if (!token.startsWith("-") || token === STDIN_OPERAND) continue;
    const option = readOptionToken(argv, index, grammar);
    if (option === undefined || isUnreplayableOption(option, grammar.get(option.spelling)!)) return undefined;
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
 * whole value is one core field. `null` marks a token that touches, or may
 * touch, a cleared option in a way an in-place edit cannot repair: a concrete
 * value, or an `--unset` whose whole value is not one core field (a comma list
 * or a schema field name, which may store the cleared value under another
 * name or hold a comma itself).
 */
function visibleClear(token: OptionToken, clearedKeys: ReadonlyMap<string, string>): VisibleClear | null | undefined {
  if (token.spelling === "--unset") {
    if (token.value === undefined) return null;
    // Any other value may name a schema field: one that stores the cleared value under another name, or whose
    // own name holds a comma (the create parser resolves the whole name before splitting a list).
    const definition = resolveCreateCoreUnsetField(token.value);
    if (definition === undefined) return null;
    return clearedKeys.has(definition.optionKey) ? { token, key: definition.optionKey } : undefined;
  }
  const key = canonicalizeCommandOptionKey("create", token.spelling);
  if (key === undefined || !clearedKeys.has(key)) return undefined;
  return token.value !== undefined && isLegacyNoneToken(token.value) ? { token, key } : null;
}

/**
 * Locate exactly one visible clear per cleared option. Undefined when a token
 * touches a cleared option ambiguously, or an option's clear is missing or
 * typed more than once.
 */
function locateClears(tokens: readonly OptionToken[], clearedKeys: ReadonlyMap<string, string>): VisibleClear[] | undefined {
  const clears: VisibleClear[] = [];
  for (const token of tokens) {
    const clear = visibleClear(token, clearedKeys);
    if (clear === null) return undefined;
    if (clear !== undefined) clears.push(clear);
  }
  const keys = clears.map((clear) => clear.key);
  return new Set(keys).size === keys.length && keys.length === clearedKeys.size ? clears : undefined;
}

/**
 * The tokens that replace one clear. A legacy-none operand keeps its flag and
 * shape; an `--unset` becomes the attached `<flag>=<placeholder>`, because the
 * cleared option's own grammar may differ from `--unset`'s (a variadic option
 * would take a following positional title as another value).
 */
function clearReplacement({ token, key }: VisibleClear, clearedKeys: ReadonlyMap<string, string>): string[] {
  if (token.spelling === "--unset") return [`${clearedKeys.get(key)!}=${VALUE_PLACEHOLDER}`];
  return token.attached ? [`${token.spelling}=${VALUE_PLACEHOLDER}`] : [token.spelling, VALUE_PLACEHOLDER];
}

/**
 * Whether replacing an `--unset` with this option would move it to another
 * parser: a program-level option leaves the create options, so the tokens
 * around it would parse differently (an optional-value flag before it would
 * take a positional title). A legacy-none operand keeps its own flag in place.
 */
function movesToAnotherParser(clear: VisibleClear, clearedKeys: ReadonlyMap<string, string>, grammar: ReadonlyMap<string, FlagGrammar>): boolean {
  return clear.token.spelling === "--unset" && grammar.get(clearedKeys.get(clear.key)!)?.global === true;
}

/** Rebuild a create invocation with each cleared option's clear replaced in place; undefined when that cannot be done safely. */
function rebuildCreateInvocation(argv: readonly string[], missingFlags: readonly string[]): string[] | undefined {
  // A caller's own "<value>" would be indistinguishable from the operand the caller is asked to fill in.
  if (argv.some((arg) => arg.includes(VALUE_PLACEHOLDER))) return undefined;
  const clearedKeys = parseBootstrapCommandName([...argv]) === "create" ? resolveClearedKeys(missingFlags) : undefined;
  const grammar = createFlagGrammar();
  const tokens = clearedKeys === undefined ? undefined : scanCreateOptionTokens(argv, grammar);
  const clears = tokens === undefined ? undefined : locateClears(tokens, clearedKeys!);
  if (clears === undefined) return undefined;
  if (clears.some((clear) => movesToAnotherParser(clear, clearedKeys!, grammar))) return undefined;
  const replacements = new Map(clears.map((clear) => [clear.token.index, clear] as const));
  const rebuilt: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const clear = replacements.get(index);
    if (clear === undefined) {
      rebuilt.push(argv[index]!);
      continue;
    }
    rebuilt.push(...clearReplacement(clear, clearedKeys!));
    index += clear.token.width - 1;
  }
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
  // The tracker prefix is caller data too: a "<value>" in it could not be told apart from the operand to fill in.
  const rebuilt = scopePrefix === null || scopePrefix.some((arg) => arg.includes(VALUE_PLACEHOLDER)) ? undefined : rebuildCreateInvocation(argv, recovery.missing);
  if (rebuilt === undefined) return recovery;
  const retry = [...scopePrefix!, ...rebuilt];
  // The exact argv always; the copyable line only when it replays every byte the caller does not fill in
  // (the placeholder, which no original argument holds, is theirs to replace), tracker prefix included.
  const copyable = isCopyableRetryArgv(retry.map((arg) => arg.replaceAll(VALUE_PLACEHOLDER, "value")));
  return { ...recovery, ...(copyable ? { suggested_retry: renderPmCommand(retry) } : {}), suggested_retry_args: retry };
}
