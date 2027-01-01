/**
 * @module cli/runtime/invocation-options
 * Preserves global-option boundaries, contributed flag schemas and read-output provenance.
 */
import { Command } from "commander";
import { GLOBAL_FLAG_CONTRACTS, resolveSubcommandFlagContractsForCommand } from "../../sdk/cli-contracts.js";
import { resolveExtensionCommandInheritedFlagContracts } from "../../sdk/cli-contracts/flag-contracts.js";
import { resolvePmCommandOperation } from "../../sdk/cli-contracts/command-aliases.js";
import {
  PM_READ_OUTPUT_SURFACE_CONTRACTS,
  applyReadOutputIncludeModes,
  readOutputIncludeModeOptions,
  resolveReadOutputSurface
} from "../../sdk/read-output-contracts.js";
import {
  type FlagDefinition,
  type GlobalOptions,
  EXIT_CODE,
  PmCliError,
  createEmptyExtensionRegistrationRegistry,
  hasActiveCommandHandler,
} from "../../sdk/runtime-primitives.js";
import { extractProvidedOptionFlags } from "../argv-utils.js";
import {
  type ExtensionCommandHelpDescriptor,
  normalizeExtensionCommandPath,
  optionBySecondName
} from "../extension-command-help.js";
import {
  type ArgvCommandOption,
  type ArgvOptionScope,
  type LooseCommandFlagDefinition,
  type LooseOptionRefusalListing,
  coerceLooseCommandOptionsWithFlagDefinitions,
  deliverShortOnlyOptionKeys,
  collectExtensionFlagDefinitionsForCommand,
  collectLooseCommandOptionKeysForDefinitions,
  resolveExtensionFlagOptionKey,
  parseLooseCommandOptions,
  refuseConflictingArgvOptionSpellings,
  orderArgvRepeatableSwitchOccurrences,
  validateLooseCommandOptionsWithFlagDefinitions
} from "../../sdk/extension/command-options.js";
import { commandLineage, partOfLine, recordStop, refuseOptionWithoutValue } from "./missing-option-value.js";
import { refuseExtraOperands, renderOperandUsage } from "../../sdk/extension/action-operands.js";
import {
  getCommandPath,
  setResolvedGlobalOptions
} from "../registration-helpers.js";

const READ_OUTPUT_INVOCATION_PROVENANCE = Symbol.for("pm.readOutputInvocationProvenance");
/** The key cliReadOutputOptions reads the handler's post-synchronization options under (sdk/read-output/provenance). */
const CLI_HANDLER_READ_OPTIONS = Symbol.for("pm.cliHandlerReadOptions");
/** The key nativeHandlerRuns reads the handler identity dispatch settled under (sdk/read-output/provenance). */
const DISPATCH_NATIVE_HANDLER_RUNS = Symbol.for("pm.dispatchNativeHandlerRuns");

/** Root-only host flags by the option key Commander delivers them under; extension commands never inherit them. */
const ROOT_ONLY_FLAG_BY_OPTION_KEY: ReadonlyMap<string, string> = new Map(
  GLOBAL_FLAG_CONTRACTS.filter((contract) => contract.reservation_scope === "root_only").map(
    (contract) => [resolveExtensionFlagOptionKey({ long: contract.flag }) as string, contract.flag] as const,
  ),
);

/** Carry private read-output provenance across Commander's option rebuilds. */
function copyReadOutputInvocationProvenance(source: object, target: object): void {
  const provenance = Reflect.get(source, READ_OUTPUT_INVOCATION_PROVENANCE);
  if (provenance !== undefined) {
    Reflect.set(target, READ_OUTPUT_INVOCATION_PROVENANCE, provenance);
  }
}

/**
 * How a native handler reads its options when it does not read Commander's
 * leaf `opts()` alone. `ancestors-win` is Commander's `optsWithGlobals()`, where
 * an ancestor's value replaces the leaf's (the package and extension lifecycle
 * handlers, whose parent command consumes a flag both declare). `leaf-wins` lets
 * the leaf's own values replace the ancestors' (`files discover`, whose flags the
 * parent `files` command may consume).
 */
type CliHandlerOptionView = "ancestors-win" | "leaf-wins";

const CLI_HANDLER_OPTION_VIEWS = new WeakMap<Command, CliHandlerOptionView>();

/** Declare, where a native command is registered, how its handler reads its options. Returns the command. */
function declareCliHandlerOptionView<T extends Command>(command: T, view: CliHandlerOptionView): T {
  CLI_HANDLER_OPTION_VIEWS.set(command, view);
  return command;
}

/** Declare one view for a command and every subcommand registered under it so far. */
function declareCliHandlerOptionViewTree(command: Command, view: CliHandlerOptionView): void {
  declareCliHandlerOptionView(command, view);
  for (const child of command.commands) declareCliHandlerOptionViewTree(child, view);
}

/**
 * The options a native handler reads, by its declared view (leaf `opts()` when
 * none is declared). Native handlers call this, and the CLI records it as the
 * view read-output admission and finalization judge, so both read one function
 * (Codex review round 21 of PR #1815).
 */
function readCliHandlerOptions(command: Command): Record<string, unknown> {
  const view = CLI_HANDLER_OPTION_VIEWS.get(command);
  if (view === undefined) return command.opts();
  const merged = command.optsWithGlobals() as Record<string, unknown>;
  return view === "ancestors-win" ? merged : { ...merged, ...command.opts() };
}

/**
 * The options the handler dispatch runs reads: an active extension handler
 * receives a copy of the command options the last override returned
 * (runActiveCommandHandler clones them), without a key the override removed
 * that Commander still keeps, and a native handler reads its declared view
 * (CodeRabbit review of PR #1815).
 */
function cliDispatchHandlerOptions(actionCommand: Command, commandPath: string, commandOptions: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return hasActiveCommandHandler(commandPath) ? Object.fromEntries(Object.entries(commandOptions)) : readCliHandlerOptions(actionCommand);
}

/**
 * Record the options the handler reads after Commander synchronization on the
 * command options, hidden from extensions, so read-output admission and output
 * finalization judge a key an override omitted that Commander still hands the
 * handler, and an ancestor's value a lifecycle handler reads over the leaf's.
 * When dispatch has settled which handler runs (the native action after an
 * extension handler declined), `nativeHandler` records it, and admission and
 * finalization judge that handler's branch rules.
 */
function recordCliHandlerReadOptions(commandOptions: Record<string, unknown>, handlerOptions: Record<string, unknown>, nativeHandler?: boolean): void {
  Reflect.set(commandOptions, CLI_HANDLER_READ_OPTIONS, { ...handlerOptions });
  if (nativeHandler !== undefined) Reflect.set(commandOptions, DISPATCH_NATIVE_HANDLER_RUNS, nativeHandler);
}

/**
 * Record which handler dispatch settled on, leaving the option view as it was
 * recorded: an extension handler that took a native command path (list-open)
 * produced the page, which a registry lookup by the read surface's normalized
 * name (list) would miss (CodeRabbit review of PR #1869).
 */
function recordCliDispatchedHandler(commandOptions: Record<string, unknown>, nativeHandler: boolean): void {
  Reflect.set(commandOptions, DISPATCH_NATIVE_HANDLER_RUNS, nativeHandler);
}

/** Record the exact compatibility flags present in the raw CLI invocation. */
function recordCliReadOutputInvocationProvenance(actionCommand: Command, commandPath: string, commandOptions: Record<string, unknown>): void {
  const surface = resolveReadOutputSurface(commandPath, commandOptions);
  if (!surface) return;
  let rootCommand = actionCommand;
  while (rootCommand.parent) rootCommand = rootCommand.parent;
  const rawArgs = (rootCommand as Command & { rawArgs: string[] }).rawArgs;
  const providedFlags = new Set(extractProvidedOptionFlags(rawArgs.slice(2)));
  const contract = PM_READ_OUTPUT_SURFACE_CONTRACTS.find((candidate) => candidate.command === surface);
  const explicitLegacyAliases = Object.values(contract?.dimensions ?? {}).flatMap((dimension) =>
    dimension.legacy_aliases.flatMap((alias) => (providedFlags.has(alias.flag) ? [alias.flag] : [])),
  );
  const previous = Reflect.get(commandOptions, READ_OUTPUT_INVOCATION_PROVENANCE) as
    | {
        canonical_include_modes?: string[];
      }
    | undefined;
  Reflect.set(commandOptions, READ_OUTPUT_INVOCATION_PROVENANCE, {
    canonical_include_modes: previous?.canonical_include_modes ?? [],
    explicit_legacy_aliases: explicitLegacyAliases,
    cli_invocation_observed: true,
  });
  copyReadOutputInvocationProvenance(commandOptions, actionCommand);
}

/** Resolve declared ancestor options before host preparation, preserving leaf values and refusing controls the selected leaf cannot apply. */
function collectCommandInvocationOptions(command: Command): Record<string, unknown> {
  const allOptions = command.optsWithGlobals() as Record<string, unknown>;
  const commandPath = getCommandPath(command);
  if (resolvePmCommandOperation(commandPath) === commandPath) return allOptions;
  const ownOptions = command.opts() as Record<string, unknown>;
  for (let parent = command.parent; parent?.parent; parent = parent.parent) {
    for (const option of parent.options) {
      const key = option.attributeName();
      const suppliedOnParent = parent.getOptionValueSource(key) === "cli";
      if (suppliedOnParent && !command.options.some(/** Require the selected leaf to declare the exact ancestor flag before forwarding a supplied value. */ (candidate) => candidate.long === option.long)) {
        throw new PmCliError(`Unknown option '${option.long}' for ${commandPath}`, EXIT_CODE.USAGE, {
          code: "unknown_option",
          flag: option.long,
          required: `Use options declared by pm ${commandPath} --help.`,
        });
      }
      if (suppliedOnParent && command.getOptionValueSource(key) !== "cli") {
        const value: unknown = parent.getOptionValue(key);
        command.setOptionValueWithSource(key, value, "cli");
      }
      if (key in ownOptions) {
        allOptions[key] = ownOptions[key];
      } else {
        delete allOptions[key];
      }
    }
  }
  return allOptions;
}

/* c8 ignore start */

/**
 * Hand canonical `--output-include` projection modes to the command that owns
 * them, leaving only field selectors for post-execution projection.
 *
 * `--output-include brief` must be the exact behaviour of `--brief`, which the
 * emitted migration hint promises; a mode can only be honoured before the
 * command computes its rows, so it cannot be resolved by the output layer.
 */
function forwardReadOutputIncludeModes(actionCommand: Command, commandPath: string, globalOptions: GlobalOptions, commandOptions: Record<string, unknown>): void {
  recordCliReadOutputInvocationProvenance(actionCommand, commandPath, commandOptions);
  const requested = globalOptions.outputInclude;
  if (requested === undefined) return;
  const { selectors, modes } = applyReadOutputIncludeModes(commandPath, requested, commandOptions);
  if (commandPath === "get" && typeof commandOptions.fields === "string") {
    actionCommand.setOptionValueWithSource("fields", commandOptions.fields, "cli");
  }
  if (modes.length === 0) return;
  copyReadOutputInvocationProvenance(commandOptions, actionCommand);
  const modeOptions = readOutputIncludeModeOptions(commandPath);
  for (const mode of modes) {
    const key = modeOptions.get(mode)!;
    const value = commandOptions[key];
    actionCommand.setOptionValueWithSource(key, value, "cli");
  }
  const residual = selectors.length > 0 ? selectors.join(",") : undefined;
  if (residual === undefined) {
    delete globalOptions.outputInclude;
  } else {
    globalOptions.outputInclude = residual;
  }
  // The resolved-global cache is cleared and re-read from Commander before the
  // handler runs, so the consumed modes have to leave the parsed option too.
  for (let scope: Command | null = actionCommand; scope; scope = scope.parent) {
    scope.setOptionValueWithSource("outputInclude", residual, "cli");
  }
  setResolvedGlobalOptions(actionCommand, globalOptions);
}

/** Separate handler options from global controls, then validate and coerce contributed flags against the command's declared schema. */
function extractCommandScopedOptions(
  command: Command,
  commandArgs: string[],
  declaredFlagDefinitions: LooseCommandFlagDefinition[] = [],
  refusalListing?: LooseOptionRefusalListing,
): Record<string, unknown> {
  const allOptions = collectCommandInvocationOptions(command);
  // A flag that takes the second name of an option gives way to the value the user gave that option: it is not missing
  // then, and its default does not count.
  const extensionFlagDefinitions = declaredFlagDefinitions.filter((definition) => {
    const option = optionBySecondName(command, definition);
    return option === undefined || allOptions[option.attributeName()] === undefined;
  });
  const scoped: Record<string, unknown> = { ...allOptions };
  copyReadOutputInvocationProvenance(command, scoped);
  delete scoped.json;
  delete scoped.quiet;
  delete scoped.path;
  delete scoped.pmPath;
  delete scoped.noExtensions;
  delete scoped.extensions;
  delete scoped.profile;
  delete scoped.pager;
  // Global output controls must not leak into per-command mutation fields.
  delete scoped.changedFields;
  delete scoped.fullChangedFields;
  delete scoped.idOnly;
  delete scoped.lean;
  delete scoped.tokenAccounting;
  delete scoped.outputInclude;
  delete scoped.outputLimit;
  delete scoped.outputBudget;
  delete scoped.outputFormat;
  delete scoped.outputSession;
  // pm-gh1576: expected revisions bind through the invocation scope, never as a command field.
  delete scoped.expectHash;

  // Commander keeps operands after `--` in the arguments of the command, where they can look like options.
  const looseOptions = parseLooseCommandOptions((Reflect.get(command, COMMAND_UNREAD_TOKENS) as string[] | undefined) ?? commandArgs);
  for (const [key, value] of Object.entries(looseOptions)) {
    /* c8 ignore next */
    if (scoped[key] === undefined) {
      scoped[key] = value;
    }
  }
  // Before the missing options are named, whose retry would keep a flag that the command refuses. A core command that an
  // extension only augments keeps its own --all and --explain. Other undeclared options still reach a zero-flag
  // command's handler: released packages read them (pm-4of199).
  if (refusalListing !== undefined) refuseUndeclaredRootOnlyOptions(scoped, extensionFlagDefinitions, getCommandPath(command));
  if (extensionFlagDefinitions.length > 0) {
    deliverShortOnlyOptionKeys(scoped, extensionFlagDefinitions);
    const extensionOptionKeys = collectLooseCommandOptionKeysForDefinitions(extensionFlagDefinitions);
    const coreFlagDefinitions = resolveSubcommandFlagContractsForCommand(getCommandPath(command)).map((contract) => ({
      long: contract.flag,
      short: contract.short,
      aliases: contract.aliases,
    }));
    const optionsToValidate: Record<string, unknown> = { ...looseOptions };
    for (const key of extensionOptionKeys) {
      /* c8 ignore next */
      if (scoped[key] !== undefined) {
        optionsToValidate[key] = scoped[key];
      }
    }

    validateLooseCommandOptionsWithFlagDefinitions(optionsToValidate, [...coreFlagDefinitions, ...extensionFlagDefinitions], getCommandPath(command), refusalListing);
    // A repeatable switch's bare and attached occurrences reach the handler in argv order (pm-g2zzus).
    const occurrenceSource = orderArgvRepeatableSwitchOccurrences(looseOptions, collectCommandOptionScopes(command), extensionFlagDefinitions);
    const coerced = coerceLooseCommandOptionsWithFlagDefinitions(scoped, extensionFlagDefinitions, occurrenceSource, getCommandPath(command));
    copyReadOutputInvocationProvenance(scoped, coerced);
    return coerced;
  }
  return scoped;
}

/* c8 ignore stop */

/**
 * Refuse root-only host controls (`--all`, `--explain`) that an extension
 * command did not declare (pm-gh1666). They parse on the root program, so they
 * reach scoped options without appearing in the leaf argv, and would otherwise
 * arrive in the handler's `context.options`. Applies whether or not the
 * command declares other flags.
 */
function refuseUndeclaredRootOnlyOptions(
  options: Record<string, unknown>,
  definitions: readonly LooseCommandFlagDefinition[],
  commandPath: string,
): void {
  // Only a declared long flag owns the root-only spelling; a short alias that normalizes to the same key does not.
  const declared = collectLooseCommandOptionKeysForDefinitions(definitions.map(({ long }) => ({ long })));
  const supplied = [...ROOT_ONLY_FLAG_BY_OPTION_KEY].find(([key]) => options[key] !== undefined && !declared.has(key));
  if (supplied === undefined) return;
  const flag = supplied[1];
  throw new PmCliError(`Unknown option '${flag}' for extension command '${commandPath}'. ${flag} is a root-only pm flag and this command does not declare it.`, EXIT_CODE.USAGE, {
    code: "unknown_option",
    flag,
    required: `Remove ${flag}, or use it on the root command (pm --help ${flag}).`,
    nextSteps: [`Run pm contracts --command ${commandPath} --flags-only --json to list the flags this command accepts.`],
  });
}

/** Collect contributed flag definitions for the command paths traversed by this invocation. */
function collectExtensionFlagDefinitionsForInvocation(
  registrations: ReturnType<typeof createEmptyExtensionRegistrationRegistry>,
  commandPath: string,
  commandArgs: string[],
): FlagDefinition[] {
  const exact = collectExtensionFlagDefinitionsForCommand(registrations, commandPath);
  const pathParts = [commandPath];
  let nestedMatch: FlagDefinition[] = [];
  for (const arg of commandArgs) {
    if (arg.startsWith("-")) {
      break;
    }
    pathParts.push(arg);
    const nested = collectExtensionFlagDefinitionsForCommand(registrations, pathParts.join(" "));
    if (nested.length > 0) {
      nestedMatch = nested;
    }
  }
  return nestedMatch.length > 0 ? nestedMatch : exact;
}

/** Read contributed positional argument definitions for a dynamic command. */
function dynamicCommandArguments(descriptor: ExtensionCommandHelpDescriptor): ExtensionCommandHelpDescriptor["arguments"] {
  return descriptor.arguments ?? [];
}

/**
 * Reports whether {@link commandPath} is the generated command path of a
 * registered importer (`<name> import`) or exporter (`<name> export`). Importers
 * and exporters read/write a source/destination via flags and take no positional
 * operand, so an unexpected positional is a usage error; free-form
 * `registerCommand` commands intentionally accept positionals via `context.args`
 * and are excluded.
 */
function isImporterOrExporterCommandPath(registrations: ReturnType<typeof createEmptyExtensionRegistrationRegistry> | null, commandPath: string): boolean {
  if (!registrations) {
    return false;
  }
  const normalized = normalizeExtensionCommandPath(commandPath);
  return (
    registrations.importers.some((entry) => normalizeExtensionCommandPath(`${entry.importer} import`) === normalized) ||
    registrations.exporters.some((entry) => normalizeExtensionCommandPath(`${entry.exporter} export`) === normalized)
  );
}

const COMMAND_OPTION_TOKENS = Symbol("pm.commandOptionTokens");
/** Tokens before `--` that the command's own parser did not recognize, for the loose parser. */
const COMMAND_UNREAD_TOKENS = Symbol("pm.commandUnreadTokens");
/** Operands a command was given, which decide whether a command below it runs. */
const COMMAND_OPERANDS = Symbol("pm.commandOperands");
const CAPTURES_OPTION_TOKENS = Symbol("pm.capturesOptionTokens");

/**
 * Record the tokens Commander hands this command's own option parser
 * (pm-wlxf8f). Commander keeps only the last value of an option, so these
 * tokens are the one record of which spelling supplied which value. Each
 * command is patched once.
 */
function captureCommandOptionTokens(command: Command): void {
  if (Reflect.get(command, CAPTURES_OPTION_TOKENS) === true) return;
  Reflect.set(command, CAPTURES_OPTION_TOKENS, true);
  const parseOptions = command.parseOptions.bind(command);
  command.parseOptions = (argv: string[]) => {
    Reflect.set(command, COMMAND_OPTION_TOKENS, [...argv]);
    const parsed = parseOptions(argv);
    refuseMissingValuesOfRunningCommand(command, argv, parsed);
    const terminator = parsed.unknown.indexOf("--");
    Reflect.set(command, COMMAND_UNREAD_TOKENS, terminator === -1 ? parsed.unknown : parsed.unknown.slice(0, terminator));
    return parsed;
  };
}

const isChildNamed = (command: Command, name: string | undefined): boolean =>
  name !== undefined && command.commands.some((child) => child.name() === name || child.aliases().includes(name));

/** Where the last of some words stands in the line they are left of, after the commands above took their options out. */
function positionInLine(line: readonly string[], words: readonly string[]): number {
  return words.reduce((position, word) => line.indexOf(word, position + 1), -1);
}

/**
 * Judge the whole line once the command that runs has read its options. That is the first one whose operands name no
 * command below it. Commander hands a command the operands its parent found, without the name. A command with positional
 * options that finds the name among its own words stops there, so its options are judged up to the name, and the words
 * in front of it say nothing about the command below.
 */
function refuseMissingValuesOfRunningCommand(command: Command, argv: readonly string[], parsed: { operands: string[]; unknown: string[] }): void {
  const inherited = command.parent ? (Reflect.get(command.parent, COMMAND_OPERANDS) as string[] | undefined) ?? [] : [];
  const operands = [...inherited.slice(1), ...parsed.operands];
  Reflect.set(command, COMMAND_OPERANDS, operands);
  const line = (Reflect.get(commandLineage(command).at(-1)!, COMMAND_OPTION_TOKENS) as string[] | undefined) ?? argv;
  const hasStopped = Reflect.get(command, "_enablePositionalOptions") === true && isChildNamed(command, parsed.operands[0]);
  recordStop(command, hasStopped ? positionInLine(line, argv.slice(0, argv.length - parsed.unknown.length)) : undefined);
  if (!hasStopped && isChildNamed(command, operands[0])) return;
  const tokens = partOfLine(command, line);
  refuseOptionWithoutValue(command, (optionOf) => ({ tokens, optionOf, includesLooseFlags: false, negativeNumbersAreValues: readsNegativeNumbers(command) }));
}

/** The options a command registered with Commander, by spelling. */
function indexCommandOptions(command: Command): Map<string, ArgvCommandOption> {
  const options = new Map<string, ArgvCommandOption>();
  for (const option of command.options) {
    const entry: ArgvCommandOption = { arity: option.required ? "required" : option.optional ? "optional" : "none", key: option.attributeName(), variadic: option.variadic };
    for (const spelling of [option.short, option.long]) if (spelling) options.set(spelling, entry);
  }
  return options;
}

/**
 * Commander's stop rule for a command's own options: a command with
 * positional options (every pm namespace) stops at a subcommand name, and
 * one with pass-through options at its first unrecognized token. The tokens
 * after the stop belong to the subcommand's scope.
 */
function resolveCommandOptionStop(command: Command): Pick<ArgvOptionScope, "stop"> {
  const passThrough = Reflect.get(command, "_passThroughOptions") === true;
  if (!passThrough && Reflect.get(command, "_enablePositionalOptions") !== true) return {};
  return {
    stop: {
      atSubcommand: (token) => isChildNamed(command, token),
      atFirstUnrecognized: passThrough,
    },
  };
}

/** Commander reads a negative number as a value unless the command or an ancestor has a numeric short option. */
const readsNegativeNumbers = (command: Command): boolean =>
  !commandLineage(command).some((entry) => entry.options.some((option) => option.short !== undefined && /^-\d$/u.test(option.short)));

/** The option scope of one command over the tokens its parser receives. */
function commandOptionScope(command: Command, tokens: readonly string[], includesLooseFlags: boolean): ArgvOptionScope {
  const options = indexCommandOptions(command);
  return {
    tokens,
    optionOf: (spelling) => options.get(spelling),
    includesLooseFlags,
    negativeNumbersAreValues: readsNegativeNumbers(command),
    ...resolveCommandOptionStop(command),
  };
}

/**
 * The option scopes on a command's dispatch path, each with the tokens its own
 * parser received. Every command between the root and the leaf is a scope,
 * because Commander lets a command consume its own options anywhere after its
 * name, so a value an ancestor consumed never reaches the leaf's tokens. The
 * root only holds host flags, which no extension can declare.
 */
function collectCommandOptionScopes(command: Command): ArgvOptionScope[] {
  const path: Command[] = [];
  for (let scope: Command | null = command; scope?.parent; scope = scope.parent) path.unshift(scope);
  const scopes: ArgvOptionScope[] = [];
  for (const scope of path) {
    const tokens = Reflect.get(scope, COMMAND_OPTION_TOKENS) as string[] | undefined;
    if (tokens === undefined) continue;
    scopes.push(commandOptionScope(scope, tokens, scope === command));
  }
  return scopes;
}

/** Refuse two spellings of one declared extension flag with different values, across every scope on the dispatch path. */
function refuseConflictingCommandOptionSpellings(
  command: Command,
  definitions: readonly LooseCommandFlagDefinition[],
  commandPath: string,
): void {
  if (definitions.length === 0) return;
  refuseConflictingArgvOptionSpellings(collectCommandOptionScopes(command), definitions, commandPath);
}

/** Reject a call that leaves out a required positional argument. */
function requireDeclaredOperands(descriptor: ExtensionCommandHelpDescriptor, args: string[]): void {
  const declaration = { ...descriptor, arguments: dynamicCommandArguments(descriptor) };
  if (args.length < declaration.arguments.filter((argument) => argument.required).length) {
    const hints = descriptor.failure_hints.map((hint) => ` ${hint}`).join("");
    throw new PmCliError(`Missing required argument for extension command '${descriptor.command}'. Usage: ${renderOperandUsage(declaration)}${hints}`, EXIT_CODE.USAGE);
  }
}

/** Convert a parsed option key to its canonical dashed flag spelling for actionable usage errors. */
function formatDynamicOptionFlag(optionKey: string): string {
  return `--${optionKey
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/_/g, "-")
    .toLowerCase()}`;
}

/**
 * What an unknown-option refusal on an extension-created command lists
 * (pm-4of199): the flags it declares, then the host flags it inherits from
 * the same declaration `pm contracts` publishes as `inherited_flags`. The
 * host definitions it is also validated against include `--no-extensions`
 * and, on a non-read command, read-output controls it refuses.
 */
function resolveExtensionCommandRefusalListing(
  definitions: readonly LooseCommandFlagDefinition[],
  readOutput: boolean,
): Required<LooseOptionRefusalListing> {
  return {
    definitions,
    inheritedFlags: resolveExtensionCommandInheritedFlagContracts({ readOutput }).map((contract) => contract.flag),
  };
}

/**
 * Refuse every option an extension command that declares no flags receives,
 * listing the host flags it inherits (pm-4of199). Only the dynamic dispatch
 * path applies it today: a registered handler still receives undeclared
 * options, because released packages read options they never declared.
 */
function refuseUndeclaredExtensionCommandOptions(
  options: Record<string, unknown>,
  commandPath: string,
  readOutput: boolean,
): void {
  const unknownOptions = Object.keys(options)
    .filter((key) => options[key] !== undefined)
    .sort()
    .map(formatDynamicOptionFlag);
  if (unknownOptions.length === 0) return;
  const { inheritedFlags } = resolveExtensionCommandRefusalListing([], readOutput);
  throw new PmCliError(
    `Unknown option '${unknownOptions.join(", ")}' for extension command '${commandPath}'. This command declares no flags; it accepts only the host flags ${inheritedFlags.join(", ")}.`,
    EXIT_CODE.USAGE,
    {
      code: "unknown_option",
      flag: unknownOptions[0],
      required: `Remove ${unknownOptions.join(", ")}, or ask the package to declare it with api.registerFlags.`,
      nextSteps: [`Run pm contracts --command ${commandPath} --flags-only --json to list the flags this command accepts.`],
    },
  );
}

/** Validate declared extension flags and reject all supplied options when a command declares no flags. */
function validateDynamicExtensionCommandOptions(
  descriptor: ExtensionCommandHelpDescriptor,
  options: Record<string, unknown>,
  extensionFlagDefinitions: LooseCommandFlagDefinition[],
): void {
  const readOutput = descriptor.read_output_declared === true;
  if (extensionFlagDefinitions.length > 0) {
    validateLooseCommandOptionsWithFlagDefinitions(
      options,
      extensionFlagDefinitions,
      descriptor.command,
      resolveExtensionCommandRefusalListing(extensionFlagDefinitions, readOutput),
    );
    return;
  }
  refuseUndeclaredExtensionCommandOptions(options, descriptor.command, readOutput);
}

/** Validate contributed arguments and options together before extension dispatch. */
function validateDynamicExtensionCommandInvocation(
  descriptor: ExtensionCommandHelpDescriptor | undefined,
  args: string[],
  options: Record<string, unknown>,
  extensionFlagDefinitions: LooseCommandFlagDefinition[],
): void {
  if (!descriptor) {
    return;
  }
  requireDeclaredOperands(descriptor, args);
  refuseExtraOperands(descriptor, args);
  validateDynamicExtensionCommandOptions(descriptor, options, extensionFlagDefinitions);
}

export { captureCommandOptionTokens,refuseConflictingCommandOptionSpellings,resolveExtensionCommandRefusalListing,collectExtensionFlagDefinitionsForCommand,collectExtensionFlagDefinitionsForInvocation,copyReadOutputInvocationProvenance,extractCommandScopedOptions,forwardReadOutputIncludeModes,isImporterOrExporterCommandPath,cliDispatchHandlerOptions,declareCliHandlerOptionView,declareCliHandlerOptionViewTree,readCliHandlerOptions,recordCliDispatchedHandler,recordCliHandlerReadOptions,recordCliReadOutputInvocationProvenance,refuseUndeclaredRootOnlyOptions,requireDeclaredOperands,validateDynamicExtensionCommandInvocation };
