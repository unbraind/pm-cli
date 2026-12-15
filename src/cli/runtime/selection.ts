/**
 * @module cli/runtime/selection
 * Selects core registration families and refuses implicit corrections of mutating flags.
 */
import { Command } from "commander";
import { PM_RELOCATED_COMMAND_ALIASES,findPmNamespacedCommand } from "../../sdk/cli-contracts/command-aliases.js";
import { enrichCliFlagInvocationContracts } from "../../sdk/flag-invocation-contracts.js";
import { GLOBAL_FLAG_CONTRACTS, resolveSubcommandFlagContractsForCommand } from "../../sdk/cli-contracts/flag-contracts.js";
import {
  EXIT_CODE,
  PmCliError
} from "../../sdk/runtime-primitives.js";
import { extractTypedOptionFlags,isHistoryRedactInvocation,redactSensitiveCommandArgs,renderPmCommand } from "../argv-utils.js";
import {
  findBootstrapCommandTokenIndex,
  normalizeBootstrapInvocation,
  parseBootstrapCommandName,
  parseBootstrapHelpRequest,
  removeLeadingCommandTerminator,
  resolveLifecycleVerb,
  stripGlobalBootstrapTokens
} from "../bootstrap-args.js";
import {
  isFullHelpDiscovery
} from "../help-content.js";

const VERSION_FLAG_TOKENS = new Set(["--version", "-V"]);

/**
 * Recognize the read-only package inventory (and its `list` alias) before
 * extension bootstrap. The noun is found with the host-option grammar
 * (`pm --no-changed-fields package list`), and the verb with the lifecycle
 * parser flag normalization uses (`pm package --offline list`).
 */
function isStaticExtensionInventoryInvocation(invocationArgv: string[]): boolean {
  // Decide on the invocation Commander will parse: a runner-injected `pm` token is stripped by normalization,
  // and operands after a leading `--` still route to the command (Codex review round 5).
  let normalized: string[];
  try {
    normalized = normalizeBootstrapInvocation(invocationArgv).argv;
  } catch {
    return false;
  }
  const argv = removeLeadingCommandTerminator(normalized);
  const nounIndex = findBootstrapCommandTokenIndex(argv);
  if (nounIndex === undefined) return false;
  return ["package", "packages", "extension"].includes(argv[nounIndex]!) &&
    ["inventory", "list"].includes(resolveLifecycleVerb(argv.slice(nounIndex + 1)) ?? "");
}

/** Protect literal preview candidates in the item namespace until the real parser settles the selected action; host-owned global grammar also captures the tracker roots. */
function resolveStructuredMutationPreviewInvocation(invocationArgv: string[]): { path: string | undefined } | undefined {
  const tokens = stripGlobalBootstrapTokens(invocationArgv);
  if (tokens[0] !== "item" || !invocationArgv.includes("--dry-run")) return undefined;
  const probe = new Command().configureOutput({ writeErr: () => {} }).exitOverride();
  const registered = new Set<string>();
  for (const contract of GLOBAL_FLAG_CONTRACTS) {
    for (const flag of [contract.flag, contract.short, ...(contract.aliases ?? [])]) {
      if (flag === undefined || registered.has(flag)) continue;
      registered.add(flag);
      const takesValue = contract.value_name !== undefined || contract.flag === "--pm-path";
      probe.option(`${flag}${takesValue ? " <value>" : ""}`);
    }
  }
  try {
    probe.parseOptions(invocationArgv);
  } catch {
    // The invocation's real parser owns invalid-input diagnostics. Preserve
    // preview protection when a later malformed option follows --dry-run.
  }
  const options = probe.opts<{ pmPath?: string; path?: string }>();
  return { path: options.pmPath ?? options.path };
}

const SETUP_COMMAND_NAMES = new Set(["config", "extension", "init", "install", "package", "packages", "templates", "upgrade"]);

/** Core read command names used to select the list/query registration family. */
const LIST_QUERY_COMMAND_NAMES = new Set([
  "activity",
  "aggregate",
  "context",
  "ctx",
  "events",
  "get",
  "graph",
  "history",
  "list",
  "list-all",
  "list-blocked",
  "list-canceled",
  "list-closed",
  "list-draft",
  "list-in-progress",
  "list-open",
  "search",
]);

const MUTATION_COMMAND_NAMES = new Set([
  "append",
  "close",
  "close-many",
  "comments",
  "delete",
  "deps",
  "discover",
  "docs",
  "files",
  "history-repair",
  "history-redact",
  "history-compact",
  "learnings",
  "notes",
  "plan",
  "restore",
  "update",
  "update-many",
  "create",
]);

const OPERATION_COMMAND_NAMES = new Set([
  "claim",
  "close-task",
  "contracts",
  "duplicates",
  "gc",
  "health",
  "pause-task",
  "release",
  "start-task",
  "stats",
  "test",
  "test-all",
  "test-runs",
  "test-runs-worker",
  "validate",
]);

const MUTATING_OPERATION_COMMAND_NAMES = new Set(["claim", "close-task", "pause-task", "release", "start-task", "test"]);

/** Registration-family switches computed from one CLI invocation. */
interface CoreCommandRegistrationSelection {
  setup: boolean;
  listQuery: boolean;
  mutation: boolean;
  operation: boolean;
  targetCommandName?: string;
}

const REGISTER_ALL_CORE_COMMAND_FAMILIES: CoreCommandRegistrationSelection = {
  setup: true,
  listQuery: true,
  mutation: true,
  operation: true,
};

const RUNTIME_SCHEMA_FLAG_BOOTSTRAP_COMMANDS = new Set([
  "create",
  "update",
  "update-many",
  "list",
  "list-all",
  "list-draft",
  "list-open",
  "list-in-progress",
  "list-blocked",
  "list-closed",
  "list-canceled",
  "search",
  "calendar",
  "context",
  "templates",
]);

/** Recognize version requests before loading command families. */
function invocationRequestsVersion(invocationArgv: string[]): boolean {
  return invocationArgv.some((token) => VERSION_FLAG_TOKENS.has(token));
}

/** Select relocated handlers from declared ancestor grammar while leaving malformed invocations to complete discovery. */
function resolveAncestorOptionRegistration(commandTokens: string[], namespaceRoot: string): CoreCommandRegistrationSelection | undefined {
  if (!PM_RELOCATED_COMMAND_ALIASES.some(/** Find declared relocation roots before constructing a grammar probe. */ (alias) => alias.canonical_argv[0] === namespaceRoot)) return undefined;
  const probe = new Command().configureOutput({ writeErr: /** Silence probe diagnostics because the invocation parser owns the visible refusal. */ () => {} }).exitOverride();
  for (const contract of enrichCliFlagInvocationContracts(namespaceRoot, resolveSubcommandFlagContractsForCommand(namespaceRoot))) {
    const suffix = contract.takes_value ? (contract.value_required ? " <value>" : " [value]") : "";
    for (const flag of [contract.flag, contract.short, ...(contract.aliases ?? [])]) {
      if (flag !== undefined) probe.option(`${flag}${suffix}`);
    }
  }
  try {
    const parsed = probe.parseOptions(commandTokens.slice(1));
    if (parsed.unknown.length > 0) return REGISTER_ALL_CORE_COMMAND_FAMILIES;
    const operation = findPmNamespacedCommand([namespaceRoot, ...parsed.operands])?.alias;
    if (PM_RELOCATED_COMMAND_ALIASES.some(/** Select only a declared relocated operation from parsed command operands. */ (alias) => alias.alias === operation)) {
      return { ...REGISTER_ALL_CORE_COMMAND_FAMILIES, targetCommandName: operation };
    }
  } catch {
    return REGISTER_ALL_CORE_COMMAND_FAMILIES;
  }
  return undefined;
}

/** Load only the selected core registration family, retaining complete discovery for help and unknown paths. */
function resolveCoreCommandRegistrationSelection(invocationArgv: string[]): CoreCommandRegistrationSelection {
  if (invocationRequestsVersion(invocationArgv)) {
    return {
      setup: false,
      listQuery: false,
      mutation: false,
      operation: false,
    };
  }
  if (invocationArgv.length === 0 || parseBootstrapHelpRequest(invocationArgv).requested) {
    return REGISTER_ALL_CORE_COMMAND_FAMILIES;
  }
  const commandName = parseBootstrapCommandName(invocationArgv);
  if (!commandName) {
    return REGISTER_ALL_CORE_COMMAND_FAMILIES;
  }
  const normalizedCommand = commandName.trim().toLowerCase();
  const commandTokens = stripGlobalBootstrapTokens(invocationArgv);
  const semanticCommand = findPmNamespacedCommand(commandTokens)?.alias;
  if (PM_RELOCATED_COMMAND_ALIASES.some((alias) => alias.alias === semanticCommand)) {
    return { ...REGISTER_ALL_CORE_COMMAND_FAMILIES, targetCommandName: semanticCommand };
  }
  const ancestorSelection = resolveAncestorOptionRegistration(commandTokens, normalizedCommand === "ctx" ? "context" : normalizedCommand);
  if (ancestorSelection) return ancestorSelection;
  if (SETUP_COMMAND_NAMES.has(normalizedCommand)) {
    return {
      setup: true,
      listQuery: false,
      mutation: false,
      operation: false,
      targetCommandName: normalizedCommand,
    };
  }
  if (LIST_QUERY_COMMAND_NAMES.has(normalizedCommand)) {
    return {
      setup: false,
      listQuery: true,
      mutation: false,
      operation: false,
      targetCommandName: normalizedCommand,
    };
  }
  if (MUTATION_COMMAND_NAMES.has(normalizedCommand)) {
    return {
      setup: false,
      listQuery: false,
      mutation: true,
      operation: false,
      targetCommandName: normalizedCommand,
    };
  }
  if (OPERATION_COMMAND_NAMES.has(normalizedCommand)) {
    return {
      setup: false,
      listQuery: false,
      mutation: false,
      operation: true,
      targetCommandName: normalizedCommand,
    };
  }
  return REGISTER_ALL_CORE_COMMAND_FAMILIES;
}

/** Decide whether the invocation needs the expanded help text attached to registered commands. */
function shouldAttachRichHelpTextForInvocation(invocationArgv: string[]): boolean {
  return (
    invocationArgv.length === 0 ||
    parseBootstrapHelpRequest(invocationArgv).requested ||
    (invocationArgv.includes("--explain") &&
      parseBootstrapCommandName(invocationArgv) === undefined)
  );
}

/** Decide whether extension command paths must be registered for this invocation. */
function shouldRegisterDynamicExtensionPaths(_rootProgram: Command, invocationArgv: string[]): boolean {
  if (isStaticExtensionInventoryInvocation(invocationArgv)) {
    return false;
  }
  if (invocationRequestsVersion(invocationArgv)) {
    return false;
  }
  if (isFullHelpDiscovery(invocationArgv)) {
    return true;
  }
  const helpRequest = parseBootstrapHelpRequest(invocationArgv);
  if (helpRequest.requested) {
    return true;
  }
  const commandName = parseBootstrapCommandName(invocationArgv);
  if (!commandName) {
    return false;
  }
  return true;
}

/** Decide whether the invocation needs flags supplied by the runtime item schema. */
function shouldRegisterRuntimeSchemaFlags(invocationArgv: string[]): boolean {
  if (invocationRequestsVersion(invocationArgv)) {
    return false;
  }
  const commandName = parseBootstrapCommandName(invocationArgv);
  if (!commandName) {
    return false;
  }
  return RUNTIME_SCHEMA_FLAG_BOOTSTRAP_COMMANDS.has(commandName);
}

/**
 * Project a typo trace and its canonical target into disclosure-safe source,
 * target, and retry values before they are copied into error diagnostics.
 */
function redactSensitiveFlagTypo(params: { argv: string[]; rawArgv: readonly string[]; trace: readonly BootstrapTraceEntry[]; normalizedDisplay: string; normalizedTokens: string[]; rawFrom: unknown }): {
  argv: string[];
  typed: { argv: string[]; fields: string[] };
  normalizedDisplay: string;
  sourceDisplay: string;
} {
  const rawTypoToken = String(params.rawFrom ?? "");
  const rawTypoEqualsIndex = rawTypoToken.indexOf("=");
  const rawTypoFlag = rawTypoEqualsIndex >= 0 ? rawTypoToken.slice(0, rawTypoEqualsIndex) : rawTypoToken;
  const sensitiveCanonicalFlag = params.normalizedTokens
    .map((token) => {
      const equalsIndex = token.indexOf("=");
      return equalsIndex >= 0 ? token.slice(0, equalsIndex) : token;
    })
    .find((token) => token === "--literal" || token === "--regex" || token === "--replacement");
  // Bootstrap rewrites nothing past the terminator, so a typo spelling there is an operand: reading it as the
  // canonical flag would move the redaction off the value it covers (Codex review on PR #1862).
  const terminator = params.argv.indexOf("--");
  const typoNormalizedArgv = sensitiveCanonicalFlag
    ? params.argv.map((token, index) => {
        if (terminator >= 0 && index >= terminator) return token;
        const equalsIndex = token.indexOf("=");
        const flag = equalsIndex >= 0 ? token.slice(0, equalsIndex) : token;
        return flag === rawTypoFlag ? (equalsIndex >= 0 ? `${sensitiveCanonicalFlag}${token.slice(equalsIndex)}` : sensitiveCanonicalFlag) : token;
      })
    : params.argv;
  // Bootstrap leaves a typo spelling uncorrected where it is a value (a path, a redacted flag's value), so a token is
  // redacted when either reading redacts it (Codex review on PR #1862).
  const safeArgv = redactedInEitherReading(params.argv, typoNormalizedArgv);
  const safeTypoDisplay = sensitiveCanonicalFlag && rawTypoEqualsIndex >= 0 ? `${rawTypoFlag}=[redacted]` : rawTypoToken;
  const safeNormalizedDisplay = sensitiveCanonicalFlag && params.normalizedDisplay.includes("=") ? `${sensitiveCanonicalFlag}=[redacted]` : params.normalizedDisplay;
  const hidden = hiddenTexts(params.argv, params.trace);
  // The message names the typo and its correction, which may themselves be a value the normalized redaction hides.
  const [sourceDisplay, normalizedDisplay] = withholdOverShown([safeTypoDisplay, safeNormalizedDisplay], hidden);
  return {
    argv: safeArgv,
    typed: typedAttemptInvocation(params.rawArgv, params.argv, params.trace, hidden),
    normalizedDisplay: normalizedDisplay!,
    sourceDisplay: sourceDisplay!,
  };
}

/** The flag part of an option token, without an inline value. */
function flagOf(token: string): string {
  return token.split("=", 1)[0]!;
}

/** One bootstrap normalization trace entry, as the typed attempt reads it. */
type BootstrapTraceEntry = { from: unknown; to: unknown; reason: string };

/** The first token a trace entry rewrote its input to. */
function firstRewrittenToken(entry: BootstrapTraceEntry): string {
  return String(Array.isArray(entry.to) ? entry.to[0] : entry.to);
}

/** A bare `key=value` or `key:value` token, in the shape bootstrap's shorthand reads, without its exclusions. */
const BARE_KEY_VALUE = /^([A-Za-z][A-Za-z0-9_-]*)([:=])(.*)$/su;

/** Whether the shared redactor removes a flag's value in a history-redact invocation. */
function isSensitiveHistoryRedactFlag(flag: string): boolean {
  return redactSensitiveCommandArgs(["history-redact", flag, "value"])[2] === "[redacted]";
}

/** A token as bootstrap's flag corrections read it: a typo or alias spelling takes the flag it was corrected to. */
function correctedFlagToken(token: string, trace: readonly BootstrapTraceEntry[]): string {
  for (const entry of trace) {
    if (entry.reason !== "flag_typo" && entry.reason !== "flag_alias") continue;
    const from = String(entry.from);
    const to = firstRewrittenToken(entry);
    // A long flag keeps its own inline value under the corrected name; any other spelling is matched whole.
    if (from.startsWith("--") && token.startsWith("--") && flagOf(from) === flagOf(token)) return `${flagOf(to)}${token.slice(flagOf(token).length)}`;
    if (token === from) return to;
  }
  return token;
}

/**
 * Whether bootstrap converted a bare `key=value` or `key:value` token into an
 * option whose value the redactor removes. A token bootstrap left as typed (a
 * value such as `"Literal: keep text"`) is not redacted by the normalized
 * invocation either (Codex review on PR #1862).
 */
function isSensitiveBareKeyValue(token: string, trace: readonly BootstrapTraceEntry[]): boolean {
  return trace.some((entry) => entry.reason === "bare_key_value" && String(entry.from) === token && isSensitiveHistoryRedactFlag(flagOf(firstRewrittenToken(entry))));
}

/**
 * A token with its value redacted: a long flag or bare key keeps its name and
 * separator when the text withheld (placeholders masked) lies in its value,
 * and any other spelling, which may hold the value in its name, is redacted
 * whole.
 */
function withRedactedValue(token: string, withheld?: string): string {
  const inValue = (value: string): boolean => withheld === undefined || maskPlaceholders(value).includes(withheld);
  const flag = /^(--[^=]+)=(.*)$/su.exec(token);
  if (flag && inValue(flag[2]!)) return `${flag[1]}=[redacted]`;
  const bare = BARE_KEY_VALUE.exec(token);
  return bare && inValue(bare[3]!) ? `${bare[1]}${bare[2]}[redacted]` : "[redacted]";
}

/**
 * The tokens of a typed history-redact invocation with every value redacted
 * that a reading of it would redact: as typed, and with bootstrap's flag
 * corrections applied before the terminator, which bootstrap does not rewrite
 * past. A bare `key=value` naming a redacted flag keeps only its key.
 */
function redactTypedHistoryTokens(typed: readonly string[], trace: readonly BootstrapTraceEntry[]): string[] {
  const terminator = typed.indexOf("--");
  const readings = [typed, typed.map((token, index) => (terminator >= 0 && index >= terminator ? token : correctedFlagToken(token, trace)))];
  const redactedReadings = readings.map((reading) => redactSensitiveCommandArgs(["history-redact", ...reading]).slice(1));
  return typed.map((token, index) => {
    const outcomes = readings.map((reading, readingIndex) => ({ input: reading[index], output: redactedReadings[readingIndex]![index] }));
    if (outcomes.some(({ input, output }) => output !== input && output === "[redacted]")) return "[redacted]";
    if (outcomes.some(({ input, output }) => output !== input) || isSensitiveBareKeyValue(token, trace)) return withRedactedValue(token);
    return token;
  });
}

/** Text with the redaction placeholder masked, so a value it happens to contain is not found in every redacted token. */
function maskPlaceholders(text: string): string {
  return text.replaceAll("[redacted]", "\u0000");
}

/** What the normalized invocation's own redaction hides, each with the spellings it may be typed in, and the tokens that redaction shows. */
type HiddenTexts = { groups: string[][]; safe: string[] };

/**
 * The texts the normalized invocation's redaction hides: each whole token it
 * redacts, together with every typed spelling bootstrap rewrote into that
 * token (an alias such as `--mess_age=apple`), and each inline value.
 * Placeholders are masked, and a spelling that is nothing but placeholders is
 * left out.
 */
function hiddenTexts(normalizedArgv: readonly string[], trace: readonly BootstrapTraceEntry[]): HiddenTexts {
  const safe = redactSensitiveCommandArgs(normalizedArgv);
  const groups: HiddenTexts["groups"] = [];
  const add = (spellings: string[]): void => {
    const kept = [...new Set(spellings.map(maskPlaceholders))].filter((spelling) => spelling.replaceAll("\u0000", "") !== "");
    if (kept.length > 0) groups.push(kept);
  };
  normalizedArgv.forEach((token, index) => {
    if (safe[index] === token) return;
    if (safe[index] !== "[redacted]") {
      add([token.slice(token.indexOf("=") + 1)]);
      return;
    }
    const sources = trace.filter((entry) => (Array.isArray(entry.to) ? entry.to.map(String) : [String(entry.to)]).includes(token)).map((entry) => String(entry.from));
    add([token, ...sources]);
  });
  return { groups, safe };
}

/**
 * Withhold every hidden text wherever more of these tokens hold it than tokens
 * the normalized redaction shows. Bootstrap may move or reshape a token between
 * typing and normalization (an item id given with `--id`, a bare `key:value`),
 * so this binds a field to the normalized redaction whatever a reading of the
 * typed tokens missed. A token keeps its option name when what it withholds
 * lies in its value, and is withheld whole when the name it kept still holds
 * more than the bound allows (Codex and Greptile reviews on PR #1862).
 */
function withholdOverShown(tokens: readonly string[], hidden: HiddenTexts): string[] {
  const heldSpelling = (token: string, spellings: readonly string[]): string | undefined => spellings.find((spelling) => maskPlaceholders(token).includes(spelling));
  const holding = (field: readonly string[], spellings: readonly string[]): number => field.filter((token) => heldSpelling(token, spellings) !== undefined).length;
  const overShown = (field: readonly string[]) => hidden.groups.filter((spellings) => holding(field, spellings) > holding(hidden.safe, spellings));
  const valuesWithheld = tokens.map((token) => overShown(tokens).reduce((shown, spellings) => {
    const spelling = heldSpelling(shown, spellings);
    return spelling === undefined ? shown : withRedactedValue(shown, spelling);
  }, token));
  // A whole token holds nothing once withheld, so this ends.
  let field = valuesWithheld;
  for (let excess = overShown(field); excess.length > 0; excess = overShown(field)) {
    field = field.map((token) => (excess.some((spellings) => heldSpelling(token, spellings) !== undefined) ? "[redacted]" : token));
  }
  return field;
}

/**
 * The normalized invocation, redacted where its plain or its corrected reading
 * redacts a token. Each token shows as normalized, so no field shows text the
 * normalized redaction does not: the corrected reading would re-spell a value
 * such as a `--pm-path` operand (Codex review on PR #1862).
 */
function redactedInEitherReading(normalizedArgv: readonly string[], typoNormalizedArgv: readonly string[]): string[] {
  const plain = redactSensitiveCommandArgs(normalizedArgv);
  const corrected = redactSensitiveCommandArgs(typoNormalizedArgv);
  return normalizedArgv.map((token, index) => {
    if (plain[index] === "[redacted]" || corrected[index] === "[redacted]") return "[redacted]";
    if (plain[index] !== token) return plain[index]!;
    return corrected[index] === typoNormalizedArgv[index] ? token : withRedactedValue(token);
  });
}

/**
 * The attempted invocation as the caller typed it, typos and spellings
 * included (GH-1855). For history redact, every value is redacted that a
 * reading of the typed tokens, or the normalized invocation's own redaction,
 * removes. `provided_fields` lists the typed flags up to the typed terminator.
 */
function typedAttemptInvocation(rawArgv: readonly string[], normalizedArgv: readonly string[], trace: readonly BootstrapTraceEntry[], hidden: HiddenTexts): { argv: string[]; fields: string[] } {
  // Bootstrap drops an executable alias (`pm`) at the command position; renderPmCommand adds its own.
  const aliasIndex = findBootstrapCommandTokenIndex([...rawArgv]);
  const typed = aliasIndex !== undefined && trace.some((entry) => entry.reason === "executable_alias" && String(entry.from) === rawArgv[aliasIndex])
    ? [...rawArgv.slice(0, aliasIndex), ...rawArgv.slice(aliasIndex + 1)]
    : [...rawArgv];
  const shown = isHistoryRedactInvocation(normalizedArgv) ? withholdOverShown(redactTypedHistoryTokens(typed, trace), hidden) : typed;
  const terminator = typed.indexOf("--");
  return { argv: shown, fields: extractTypedOptionFlags(terminator >= 0 ? shown.slice(0, terminator) : shown) };
}

/** Whether a refusal is a flag-typo refusal, whose recovery already echoes the typed, redacted invocation (GH-1855). */
export function isFlagTypoRefusalCode(code: unknown): boolean {
  return code === "flag_typo_requires_retry" || code === "mutating_flag_typo_requires_retry";
}

/** Refuse unknown flags with correction guidance while requiring an explicit retry for mutations. */
function enforceExplicitRetryForFlagTypos(bootstrapInvocation: ReturnType<typeof normalizeBootstrapInvocation>, rawArgv: readonly string[]): void {
  const commandName = bootstrapInvocation.commandName;
  if (!commandName) {
    return;
  }
  const typoEvent = bootstrapInvocation.trace.find((entry) => entry.reason === "flag_typo");
  if (!typoEvent) {
    return;
  }
  const normalizedTokens = Array.isArray(typoEvent.to) ? typoEvent.to : [String(typoEvent.to ?? "")].filter((entry) => entry.length > 0);
  const normalizedDisplay = normalizedTokens.length > 0 ? normalizedTokens.join(" ") : "the canonical flag";
  const mutatingCommand = MUTATION_COMMAND_NAMES.has(commandName) || MUTATING_OPERATION_COMMAND_NAMES.has(commandName);
  const code = mutatingCommand ? "mutating_flag_typo_requires_retry" : "flag_typo_requires_retry";
  const commandScope = mutatingCommand ? "mutating option" : "option";
  const safeTypo = redactSensitiveFlagTypo({
    argv: bootstrapInvocation.argv,
    rawArgv,
    trace: bootstrapInvocation.trace,
    normalizedDisplay,
    normalizedTokens,
    rawFrom: typoEvent.from,
  });
  throw new PmCliError(
    `Refusing to auto-correct ${commandScope} ${safeTypo.sourceDisplay} to ${safeTypo.normalizedDisplay}. Retry with the canonical flag so the command is explicit.`,
    EXIT_CODE.USAGE,
    {
      code,
      examples: [renderPmCommand(safeTypo.argv)],
      nextSteps: ["Retry the command with the canonical flag shown in examples."],
      // What the caller sent stays as typed; only the retry carries the correction (GH-1855).
      recovery: {
        attempted_command: renderPmCommand(safeTypo.typed.argv),
        normalized_args: safeTypo.argv,
        provided_fields: safeTypo.typed.fields,
        suggested_retry: renderPmCommand(safeTypo.argv),
      },
    },
  );
}

export { CoreCommandRegistrationSelection,LIST_QUERY_COMMAND_NAMES,enforceExplicitRetryForFlagTypos,invocationRequestsVersion,isStaticExtensionInventoryInvocation,resolveStructuredMutationPreviewInvocation,resolveCoreCommandRegistrationSelection,shouldAttachRichHelpTextForInvocation,shouldRegisterDynamicExtensionPaths,shouldRegisterRuntimeSchemaFlags };
