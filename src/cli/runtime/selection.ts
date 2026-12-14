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
function redactSensitiveFlagTypo(params: { argv: string[]; rawArgv: readonly string[]; corrections: ReadonlyMap<string, string>; rewritten: readonly string[]; normalizedDisplay: string; normalizedTokens: string[]; rawFrom: unknown }): {
  argv: string[];
  typedArgv: string[];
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
  const typoNormalizedArgv = sensitiveCanonicalFlag
    ? params.argv.map((token) => {
        const equalsIndex = token.indexOf("=");
        const flag = equalsIndex >= 0 ? token.slice(0, equalsIndex) : token;
        return flag === rawTypoFlag ? (equalsIndex >= 0 ? `${sensitiveCanonicalFlag}${token.slice(equalsIndex)}` : sensitiveCanonicalFlag) : token;
      })
    : params.argv;
  const safeArgv = redactSensitiveCommandArgs(typoNormalizedArgv);
  const typedArgv = redactTypedInvocation(params.rawArgv, params.argv, params.corrections);
  const safeTypoDisplay = sensitiveCanonicalFlag && rawTypoEqualsIndex >= 0 ? `${rawTypoFlag}=[redacted]` : rawTypoToken;
  const safeNormalizedDisplay = sensitiveCanonicalFlag && params.normalizedDisplay.includes("=") ? `${sensitiveCanonicalFlag}=[redacted]` : params.normalizedDisplay;
  return {
    argv: safeArgv,
    // The typed attempt is echoed only when no value the normalized invocation redacts survives in it: a typed
    // spelling this mapping does not follow (a bare key=value that bootstrap splits into two tokens) falls back to
    // the normalized invocation, which is redacted by construction (Codex review on PR #1862).
    typedArgv: keepsRedactedValues({ rawArgv: params.rawArgv, typedArgv, normalizedArgv: typoNormalizedArgv, redactedArgv: safeArgv, rewritten: params.rewritten }) ? typedArgv : safeArgv,
    normalizedDisplay: safeNormalizedDisplay,
    sourceDisplay: safeTypoDisplay,
  };
}

/** The flag part of an option token, without an inline value. */
function flagOf(token: string): string {
  return token.split("=", 1)[0]!;
}

/**
 * Whether a typed attempt withholds every value the normalized invocation's
 * redaction removed. Each redacted token gives its value (the part after `=`,
 * or the whole token for a separated value); an empty value cannot leak.
 *
 * Only a token the typed redaction left as typed can hold one, and bootstrap's
 * trace says which: every token it rewrote in a way the typed redaction does
 * not follow (a bare `literal=VALUE`, a merged list, a flag spelling that is
 * not a long flag), and the token after such a flag, is searched for each
 * value. Every other token reached the normalized invocation as typed, where
 * the same redaction rule applies to it, so command words, positionals and
 * flag names are never read as values (Codex and Greptile reviews on PR #1862).
 */
function keepsRedactedValues(params: { rawArgv: readonly string[]; typedArgv: readonly string[]; normalizedArgv: readonly string[]; redactedArgv: readonly string[]; rewritten: readonly string[] }): boolean {
  const values = params.normalizedArgv.flatMap((token, index) => {
    const redacted = params.redactedArgv[index];
    if (redacted === token) return [];
    // An inline value is redacted as flag=[redacted]; a separated value is replaced whole.
    const value = redacted?.endsWith("=[redacted]") === true ? token.slice(token.indexOf("=") + 1) : token;
    return value.length > 0 ? [value] : [];
  });
  const rewritten = (token: string | undefined): boolean => token !== undefined && params.rewritten.some((from) => from.includes(token));
  return params.typedArgv.every((token, index) => {
    if (token !== params.rawArgv[index]) return true;
    const previous = params.rawArgv[index - 1];
    const searched = rewritten(token) || (previous?.startsWith("-") === true && !previous.includes("=") && rewritten(previous));
    return !searched || !values.some((value) => token.includes(value));
  });
}

/**
 * What bootstrap rewrote in a way the typed redaction does not follow, as the
 * trace gives it: every rewrite but a long flag spelling it maps (see
 * typoCorrections) and the command, executable and item-id rewrites, whose
 * tokens name rather than carry values.
 */
function rewrittenTokens(trace: ReadonlyArray<{ from: unknown; to: unknown; reason: string }>): string[] {
  const naming = new Set(["executable_alias", "command_alias", "item_id_alias"]);
  return trace.filter((entry) => !naming.has(entry.reason) && !isFollowedCorrection(entry)).map((entry) => String(entry.from));
}

/**
 * Every flag bootstrap corrected one token for one token, a typo or an alias
 * spelling (`--lit_eral`), by the spelling typed, mapped to the canonical flag.
 * An entry that does not name two long flags is left out.
 */
function typoCorrections(trace: ReadonlyArray<{ from: unknown; to: unknown; reason: string }>): Map<string, string> {
  const corrections = new Map<string, string>();
  for (const entry of trace) {
    if (isFollowedCorrection(entry)) corrections.set(flagOf(String(entry.from)), correctedFlag(entry));
  }
  return corrections;
}

/** The flag a typo or alias trace entry corrects to. */
function correctedFlag(entry: { to: unknown }): string {
  return flagOf(String(Array.isArray(entry.to) ? entry.to[0] : entry.to));
}

/** Whether a trace entry corrects one long flag spelling to another, which the typed redaction maps and redacts. */
function isFollowedCorrection(entry: { from: unknown; to: unknown; reason: string }): boolean {
  return (entry.reason === "flag_typo" || entry.reason === "flag_alias") && flagOf(String(entry.from)).startsWith("--") && correctedFlag(entry).startsWith("--");
}

/**
 * The invocation as the caller typed it, typos included, with the values
 * redacted that each canonical flag's own redaction removes: every mistyped
 * flag (`--literl`, `--replacment`) is redacted as its canonical flag would
 * be, then shown under the name the caller typed (GH-1855).
 */
function redactTypedInvocation(rawArgv: readonly string[], normalizedArgv: readonly string[], corrections: ReadonlyMap<string, string>): string[] {
  const canonical = rawArgv.map((token) => {
    const target = corrections.get(flagOf(token));
    return target === undefined ? token : `${target}${token.slice(flagOf(token).length)}`;
  });
  // The command is read from the normalized invocation: the typed one may start with an executable alias such as
  // `pm`, which the redactor would take for the command (CodeRabbit review on PR #1862). A leading history-redact
  // token makes the shared redactor apply its one rule to every typed token, and is dropped again.
  const redacted = isHistoryRedactInvocation(normalizedArgv) ? redactSensitiveCommandArgs(["history-redact", ...canonical]).slice(1) : canonical;
  // Redaction keeps one token per token, so each typo flag is put back at its own place. Only a token that still
  // names the canonical flag takes the typed spelling back: a typo given as a value is a redacted value.
  return redacted.map((token, index) => {
    const typed = flagOf(rawArgv[index]!);
    const target = corrections.get(typed);
    return target === undefined || flagOf(token) !== target ? token : `${typed}${token.slice(target.length)}`;
  });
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
    corrections: typoCorrections(bootstrapInvocation.trace),
    rewritten: rewrittenTokens(bootstrapInvocation.trace),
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
        attempted_command: renderPmCommand(safeTypo.typedArgv),
        normalized_args: safeTypo.argv,
        provided_fields: extractTypedOptionFlags(safeTypo.typedArgv),
        suggested_retry: renderPmCommand(safeTypo.argv),
      },
    },
  );
}

export { CoreCommandRegistrationSelection,LIST_QUERY_COMMAND_NAMES,enforceExplicitRetryForFlagTypos,invocationRequestsVersion,isStaticExtensionInventoryInvocation,resolveStructuredMutationPreviewInvocation,resolveCoreCommandRegistrationSelection,shouldAttachRichHelpTextForInvocation,shouldRegisterDynamicExtensionPaths,shouldRegisterRuntimeSchemaFlags };
