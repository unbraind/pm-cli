/**
 * @module cli/runtime/missing-options-retry
 *
 * Completes a refusal for missing required options with a retry that adds every
 * one of them. Adding only the first made the retry fail again, once per
 * option (GH-1927).
 */
import { globalOptionTakesNextToken } from "../../sdk/cli-bootstrap.js";
import type { PmCliErrorRecoveryPayload } from "../../sdk/runtime-primitives.js";
import { renderPmCommand } from "../argv-utils.js";
import type { InvokedExtensionFlag } from "../extension-command-help.js";

/** Looks up a flag of the invoked command; undefined when the command does not declare it. */
type FlagLookup = (spelling: string) => InvokedExtensionFlag | undefined;

/** Whether the parser reads the next token as the value of this one, whatever that token looks like. */
function takesNextToken(token: string, next: string | undefined, lookup: FlagLookup): boolean {
  return globalOptionTakesNextToken(token, next) ?? (token.startsWith("-") && lookup(token)?.arity === "required");
}

/** A list value without an entry, which is why a list option that was given still counts as missing. */
const EMPTY_LIST_VALUE = /^[\s,]*$/u;

/**
 * Split an invocation where its options end, without the empty occurrences of
 * the missing options: the caller typed them, and a strict list refuses them
 * even beside a real entry.
 */
function splitInvocation(argv: readonly string[], missing: ReadonlySet<string>, lookup: FlagLookup): { options: string[]; operands: readonly string[] } {
  const options: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--") return { options, operands: argv.slice(index) };
    const equals = token.indexOf("=");
    if (equals > 0 && missing.has(token.slice(0, equals)) && EMPTY_LIST_VALUE.test(token.slice(equals + 1))) continue;
    if (!takesNextToken(token, argv[index + 1], lookup)) {
      options.push(token);
      continue;
    }
    const value = argv.slice(index + 1, index + 2);
    if (!missing.has(token) || !value.every((entry) => EMPTY_LIST_VALUE.test(entry))) options.push(token, ...value);
    index += 1;
  }
  return { options, operands: [] };
}

/**
 * Add each option `recovery.missing` names to the caller's own invocation: a
 * switch alone, any other option with a `<value>` placeholder. Added after the
 * caller's options, one never becomes the value of an option the caller typed,
 * and it stays before `--`, after which nothing is an option. `lookup` returns
 * undefined for an option the invoked command does not declare; the refusal then
 * speaks for another command, which this invocation cannot repair.
 */
export function repairMissingOptionsRecovery(
  argv: readonly string[],
  message: string,
  code: string | undefined,
  recovery: PmCliErrorRecoveryPayload | undefined,
  lookup: FlagLookup,
): PmCliErrorRecoveryPayload | undefined {
  const missing = recovery?.missing;
  if (code !== "missing_required_option" || missing === undefined || recovery?.suggested_retry !== undefined) return recovery;
  if (message.includes("failed in extension handler (")) return recovery;
  const flags = missing.map(lookup);
  const declared = flags.filter((flag) => flag !== undefined);
  if (missing.length === 0 || declared.length < flags.length) return recovery;
  const { options, operands } = splitInvocation(argv, new Set(declared.flatMap((flag) => flag.spellings)), lookup);
  const added = missing.flatMap((flag, index) => (declared[index].arity === "none" ? [flag] : [flag, "<value>"]));
  return { ...recovery, suggested_retry: renderPmCommand([...options, ...added, ...operands]) };
}
