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
  typed: { argv?: string[]; fields: string[] };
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
  const typoNormalizedArgv = sensitiveCanonicalFlag ? correctedReading(params.argv, rawTypoFlag, sensitiveCanonicalFlag) : params.argv;
  // Bootstrap leaves a typo spelling uncorrected where it is a value (a path, a redacted flag's value), so a token is
  // redacted when either reading redacts it (Codex review on PR #1862).
  const safeArgv = redactedInEitherReading(params.argv, typoNormalizedArgv);
  const safeTypoDisplay = sensitiveCanonicalFlag && rawTypoEqualsIndex >= 0 ? `${rawTypoFlag}=[redacted]` : rawTypoToken;
  const safeNormalizedDisplay = sensitiveCanonicalFlag && params.normalizedDisplay.includes("=") ? `${sensitiveCanonicalFlag}=[redacted]` : params.normalizedDisplay;
  const historyRedactDisplay = historyRedactTypoDisplay(params.argv, rawTypoToken, params.normalizedTokens);
  return {
    argv: safeArgv,
    typed: typedAttemptInvocation(params.rawArgv, params.argv, params.trace),
    normalizedDisplay: historyRedactDisplay?.normalized ?? safeNormalizedDisplay,
    sourceDisplay: historyRedactDisplay?.source ?? safeTypoDisplay,
  };
}

/**
 * The normalized invocation with every token spelled as the typo re-spelled as
 * its canonical sensitive flag. Bootstrap rewrites nothing past the terminator,
 * so a typo spelling there is an operand: reading it as the canonical flag
 * would move the redaction off the value it covers (Codex review on PR #1862).
 */
function correctedReading(argv: readonly string[], typoFlag: string, canonicalFlag: string): string[] {
  const terminator = argv.indexOf("--");
  return argv.map((token, index) => {
    if ((terminator >= 0 && index >= terminator) || flagOf(token) !== typoFlag) return token;
    return `${canonicalFlag}${token.slice(typoFlag.length)}`;
  });
}

/** The flag part of an option token, without an inline value. */
function flagOf(token: string): string {
  return token.split("=", 1)[0]!;
}

/** One bootstrap normalization trace entry, as the typed attempt reads it. */
type BootstrapTraceEntry = { from: unknown; to: unknown; reason: string };

/**
 * The typo and its correction as a history-redact refusal's message names
 * them, or undefined for any other command. Bootstrap reports no source
 * position, so the message cannot tell a typo from a matcher value holding the
 * same text: it shows flag names only, every inline value redacted, and
 * withholds a name that occurs, trimmed, inside any text the normalized
 * invocation's redaction hides. That hidden text is normalized, so a hidden
 * correction may be the typo itself: the typo is withheld with it. This
 * withholds guidance main gives when a matcher happens to hold a flag's name,
 * rather than ever show part of a matcher, and keeps the correction, and so
 * the refusal's surface, whenever it is not hidden (Codex and Greptile reviews
 * on PR #1862; source positions are pm-y0kn93).
 */
function historyRedactTypoDisplay(normalizedArgv: readonly string[], typoToken: string, correctedTokens: readonly string[]): { source: string; normalized: string } | undefined {
  if (!isHistoryRedactInvocation(normalizedArgv)) return undefined;
  const safe = redactSensitiveCommandArgs(normalizedArgv);
  const hidden = normalizedArgv.flatMap((token, index) => {
    if (safe[index] === token) return [];
    return safe[index] === "[redacted]" ? [token] : [token.slice(token.indexOf("=") + 1)];
  });
  const isHidden = (token: string): boolean => {
    const name = flagOf(token).trim();
    return name.length > 0 && hidden.some((text) => text.includes(name));
  };
  const masked = (token: string): string => {
    if (!token.startsWith("--")) return "[redacted]";
    return token.includes("=") ? `${flagOf(token)}=[redacted]` : token;
  };
  const correctionHidden = correctedTokens.some((token) => token.startsWith("--") && isHidden(token));
  return {
    source: correctionHidden || isHidden(typoToken) ? "[redacted]" : masked(typoToken),
    normalized: correctionHidden ? "[redacted]" : correctedTokens.length > 0 ? correctedTokens.map(masked).join(" ") : "the canonical flag",
  };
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
    // Only a token re-spelled from the typo's `flag=value` form is redacted inline by the corrected reading alone.
    return corrected[index] === typoNormalizedArgv[index] ? token : `${flagOf(token)}=[redacted]`;
  });
}

/**
 * The attempted invocation as the caller typed it, typos and spellings
 * included, with `provided_fields` listing the typed flags up to the typed
 * terminator (GH-1855). An invocation that normalizes to history redact is the
 * exception: its matcher values must never be shown, and bootstrap moves and
 * reshapes tokens (an item id given with `--id`, a bare `key:value`, a
 * flag-shaped value it corrects), so no reading of the typed tokens can be
 * bound to the normalized invocation's redaction. Its attempt is left to the
 * CLI, which renders every history-redact recovery from that redaction, as on
 * main; its fields are read from the same redaction and stop where the
 * normalized invocation's terminator stood before redaction (Codex and
 * Greptile reviews on PR #1862; an exact typed echo needs source positions
 * from bootstrap).
 */
function typedAttemptInvocation(rawArgv: readonly string[], normalizedArgv: readonly string[], trace: readonly BootstrapTraceEntry[]): { argv?: string[]; fields: string[] } {
  if (isHistoryRedactInvocation(normalizedArgv)) {
    const safe = redactSensitiveCommandArgs(normalizedArgv);
    const terminator = normalizedArgv.indexOf("--");
    return { fields: extractTypedOptionFlags(terminator >= 0 ? safe.slice(0, terminator) : safe) };
  }
  // Bootstrap drops an executable alias (`pm`) at the command position; renderPmCommand adds its own.
  const aliasIndex = findBootstrapCommandTokenIndex([...rawArgv]);
  const typed = aliasIndex !== undefined && trace.some((entry) => entry.reason === "executable_alias" && String(entry.from) === rawArgv[aliasIndex])
    ? [...rawArgv.slice(0, aliasIndex), ...rawArgv.slice(aliasIndex + 1)]
    : [...rawArgv];
  const terminator = typed.indexOf("--");
  const corrected = new Set(trace.filter((entry) => entry.reason === "flag_typo" || entry.reason === "flag_alias").map((entry) => String(entry.from)));
  return { argv: typed, fields: extractTypedOptionFlags(terminator >= 0 ? typed.slice(0, terminator) : typed, corrected) };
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
        ...(safeTypo.typed.argv ? { attempted_command: renderPmCommand(safeTypo.typed.argv) } : {}),
        normalized_args: safeTypo.argv,
        provided_fields: safeTypo.typed.fields,
        suggested_retry: renderPmCommand(safeTypo.argv),
      },
    },
  );
}

export { CoreCommandRegistrationSelection,LIST_QUERY_COMMAND_NAMES,enforceExplicitRetryForFlagTypos,invocationRequestsVersion,isStaticExtensionInventoryInvocation,resolveStructuredMutationPreviewInvocation,resolveCoreCommandRegistrationSelection,shouldAttachRichHelpTextForInvocation,shouldRegisterDynamicExtensionPaths,shouldRegisterRuntimeSchemaFlags };
