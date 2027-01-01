/**
 * @module cli/extension-command-help
 *
 * Provides CLI runtime support for Extension Command Help.
 */
import { publishReadOnlyDeclaration } from "../sdk/runtime-primitives.js";
import { Command, Option } from "commander";
import { PM_RELOCATED_COMMAND_ALIASES, resolvePmCommandOperation } from "../sdk/cli-contracts/command-aliases.js";
import { findBootstrapCommandTokenIndex } from "../sdk/cli-bootstrap.js";
import { expectHashAdmissionCondition, isExpectHashAdmissibleAction } from "../sdk/lifecycle/item-revision.js";
import {
  type CliFlagContract,
  resolveCoreCommandInheritedFlagContracts,
  resolveExtensionCommandInheritedFlagContracts,
} from "../sdk/cli-contracts/flag-contracts.js";
import { resolveExtensionFlagOptionKey } from "../sdk/extension/command-options.js";
import { enrichCliFlagInvocationContracts } from "../sdk/flag-invocation-contracts.js";
import {
  resolveExtensionFlagValueContract,
  resolveExtensionLongFlagName,
  type FlagDefinition,
  type RegisteredExtensionCommandDefinition,
  type RegisteredExtensionFlagDefinitions,
} from "../sdk/runtime-primitives.js";
import type {
  PmCommandCapabilityFamily,
  PmCommandVisibilityTier,
} from "../sdk/agent-capability-contracts.js";
/** Documents the extension command argument help descriptor payload exchanged by command, SDK, and package integrations. */
export interface ExtensionCommandArgumentHelpDescriptor {
  /** Value that configures or reports name for this contract. */
  name: string;
  /** Value that configures or reports required for this contract. */
  required: boolean;
  /** Value that configures or reports variadic for this contract. */
  variadic: boolean;
  /** Value that configures or reports description for this contract. */
  description?: string;
}

/** Documents the extension command help descriptor payload exchanged by command, SDK, and package integrations. */
export interface ExtensionCommandHelpDescriptor {
  /** Value that configures or reports command for this contract. */
  command: string;
  /** Value that configures or reports action for this contract. */
  action: string;
  /** Value that configures or reports description for this contract. */
  description?: string;
  /** Value that configures or reports intent for this contract. */
  intent?: string;
  /** Value that configures or reports examples for this contract. */
  examples: string[];
  /** Value that configures or reports failure hints for this contract. */
  failure_hints: string[];
  /** Value that configures or reports arguments for this contract. */
  arguments: ExtensionCommandArgumentHelpDescriptor[];
  /** Whether the package states the arguments of the command, an empty list included. */
  arguments_declared?: true;
  /** Value that configures or reports flags for this contract. */
  flags: FlagDefinition[];
  /** Minimum agent surface tier declared by the package. */
  tier: PmCommandVisibilityTier;
  /** Capability family declared by the package. */
  family: PmCommandCapabilityFamily;
  /** Whether the package declared structured read output, which admits the read-output host controls. */
  read_output_declared?: boolean;
  /** Whether the package declared that the command only reads, with `read_only` or `read_output`. */
  read_only?: true;
  /** Value that configures or reports source for this contract. */
  source?: {
    layer: "global" | "project";
    name: string;
    package?: string;
    version?: string;
  };
}

/** Documents the help option summary payload exchanged by command, SDK, and package integrations. */
export interface HelpOptionSummary {
  /** Value that configures or reports flags for this contract. */
  flags: string;
  /** Value that configures or reports long for this contract. */
  long: string | null;
  /** Value that configures or reports short for this contract. */
  short: string | null;
  /** Value that configures or reports description for this contract. */
  description: string;
  /** Value that configures or reports takes value for this contract. */
  takes_value: boolean;
  /** Value that configures or reports value required for this contract. */
  value_required: boolean;
  /** Value that configures or reports value name for this contract. */
  value_name: string | null;
  /** Value that configures or reports variadic for this contract. */
  variadic: boolean;
  /** Value that configures or reports required for this contract. */
  required: boolean;
  /** Value that configures or reports aliases for this contract. */
  aliases: string[];
  /** Value that configures or reports alias for for this contract. */
  alias_for: string | null;
  /** Fallback value used when callers do not provide an override. */
  default_value?: unknown;
  /** Runtime that owns the flag on an extension command: `host` flags arrive in `context.global`, `extension` flags in `context.options` (pm-gh1666). */
  owner?: "host" | "extension";
  /** Handler key an extension flag arrives under in `context.options`, and the key direct SDK callers pass (pm-gh1665). */
  sdk_option?: string;
}

/** Implements normalize extension command path for the public runtime surface of this module. */
export function normalizeExtensionCommandPath(commandPath: string): string {
  return commandPath
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .join(" ");
}

/** Build verified flattened-alias mappings within one extension and layer. */
export function buildCanonicalExtensionAliases(
  handlers: ReadonlyArray<{
    command: string;
    layer: "project" | "global";
    name: string;
  }>,
  definitions: ReadonlyArray<{
    command: string;
    layer: "project" | "global";
    name: string;
  }>,
): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const handler of handlers) {
    const alias = normalizeExtensionCommandPath(handler.command);
    for (const definition of definitions) {
      if (
        definition.layer !== handler.layer ||
        definition.name !== handler.name
      ) {
        continue;
      }
      const canonical = normalizeExtensionCommandPath(definition.command);
      const parts = canonical.split(" ");
      const action = parts.at(-1);
      const suffix = parts.slice(1).join(" ");
      const expectedAlias = suffix
        ? `${parts[0]}-${action} ${suffix}`
        : `${parts[0]}-${action}`;
      if (
        action &&
        alias === expectedAlias
      ) {
        aliases.set(alias, canonical);
        break;
      }
    }
  }
  return aliases;
}

/** The extension command an invocation runs. */
export interface InvokedExtensionCommand {
  /** Declaration of the command. */
  descriptor: ExtensionCommandHelpDescriptor;
  /** Index of the first token after the command's path. */
  end: number;
  /** Whether the parser may have run another command, because the words of a longer one follow with something between them. */
  isAmbiguous: boolean;
}

/** Whether every word stands among the tokens in that order, whatever stands between them. */
function holdsInOrder(tokens: readonly string[], words: readonly string[]): boolean {
  let found = 0;
  for (const token of tokens) if (token === words[found]) found += 1;
  return found === words.length;
}

/**
 * Find the extension command an invocation runs: the longest declared path at
 * the position where the parser reads the command. The value of a global option
 * before it can have the name of a command, and is never taken for one.
 */
export function findInvokedExtensionCommand(
  invocationArgv: readonly string[],
  descriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
): InvokedExtensionCommand | undefined {
  const start = findBootstrapCommandTokenIndex([...invocationArgv]);
  if (start === undefined) return undefined;
  const tokens = invocationArgv.slice(start);
  const candidates = [...descriptors]
    .map(([path, descriptor]) => ({ words: path.split(" "), descriptor }))
    .filter(({ words }) => words[0] === tokens[0] && holdsInOrder(tokens, words))
    .sort((left, right) => right.words.length - left.words.length);
  if (candidates.length === 0) return undefined;
  const adjacent = candidates.find(({ words }) => words.every((word, index) => tokens[index] === word));
  const { words, descriptor } = adjacent ?? candidates[0];
  return { descriptor, end: start + words.length, isAmbiguous: words.length < candidates[0].words.length || adjacent === undefined };
}

/** How a command declares one flag: how it is used, and every spelling of it. */
export interface DeclaredExtensionFlag {
  /** Whether the flag reads a value. */
  takesValue: boolean;
  /** Whether it is shown in help and reads at most one value (`--names <value...>` reads several). */
  isPlain: boolean;
  /** Dashed spellings that supply the flag, the long one first. */
  spellings: string[];
}

/** Find a flag in a command's declaration by one of its spellings. */
export function findDeclaredExtensionFlag(descriptor: ExtensionCommandHelpDescriptor | undefined, spelling: string): DeclaredExtensionFlag | undefined {
  for (const flag of descriptor?.flags ?? []) {
    // A declaration can carry its value name inline: `--from <tracker>`.
    const spellings = [resolveExtensionLongFlagName(flag.long), flag.short?.trim()].filter((name): name is string => Boolean(name));
    if (!spellings.includes(spelling)) continue;
    const { takesValue, valueName } = resolveExtensionFlagArity(flag);
    return { takesValue, isPlain: flag.visible !== false && !valueName?.includes("..."), spellings };
  }
  return undefined;
}

/** Resolve whether a flag of the invoked extension command consumes a value; undefined when it declares no such flag. */
export function extensionFlagTakesValueForInvocation(
  invocationArgv: readonly string[],
  normalizedMissing: string | undefined,
  descriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
): boolean | undefined {
  if (!normalizedMissing) return undefined;
  return findDeclaredExtensionFlag(findInvokedExtensionCommand(invocationArgv, descriptors)?.descriptor, normalizedMissing)?.takesValue;
}

function toNonEmptyFlagString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Canonical value-arity contract shared by extension invocation recovery, Commander parsing, and structured help. */
export function resolveExtensionFlagArity(
  definition: Readonly<FlagDefinition>,
): {
  takesValue: boolean;
  valueName: string | null;
} {
  const value = resolveExtensionFlagValueContract(definition);
  return {
    takesValue: value.value_arity !== "none",
    valueName: value.value_name,
  };
}

/** Render a visible long flag using the shared declaration metadata description. */
function formatDynamicExtensionFlagHelpLine(
  definition: FlagDefinition,
): string | null {
  const longName = resolveExtensionLongFlagName(definition.long);
  if (!longName || !longName.startsWith("--") || longName.length < 3) return null;
  const flags = formatDynamicExtensionOptionFlags(definition);
  if (!flags) return null;
  return `${flags}  ${formatDynamicExtensionOptionDescription(definition)}`;
}

function buildDynamicExtensionFlagHelp(
  definitions: FlagDefinition[],
): string | null {
  const lines = [
    ...new Set(
      definitions
        .map(formatDynamicExtensionFlagHelpLine)
        .filter((line): line is string => line !== null),
    ),
  ].sort((left, right) => left.localeCompare(right));
  if (lines.length === 0) {
    return null;
  }
  return `\nExtension-provided flags:\n  ${lines.join("\n  ")}`;
}

/** Implements collect dynamic extension flag help by command for the public runtime surface of this module. */
export function collectDynamicExtensionFlagHelpByCommand(
  registrations: RegisteredExtensionFlagDefinitions[],
): Map<string, string> {
  const grouped = new Map<string, FlagDefinition[]>();
  for (const registration of registrations) {
    const commandPath = normalizeExtensionCommandPath(
      registration.target_command,
    );
    if (commandPath.length === 0) {
      continue;
    }
    const existing = grouped.get(commandPath) ?? [];
    existing.push(...registration.flags);
    grouped.set(commandPath, existing);
  }

  const entries = [...grouped.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const helpByCommand = new Map<string, string>();
  for (const [commandPath, definitions] of entries) {
    const helpText = buildDynamicExtensionFlagHelp(definitions);
    if (!helpText) {
      continue;
    }
    helpByCommand.set(commandPath, helpText);
  }
  return helpByCommand;
}

function normalizeExtensionCommandAction(
  commandPath: string,
  action: string | undefined,
): string {
  if (typeof action !== "string" || action.trim().length === 0) {
    return commandPath.replace(/\s+/g, "-");
  }
  return action.trim().toLowerCase();
}

function normalizeExtensionCommandStringList(
  values: string[] | undefined,
): string[] {
  if (!Array.isArray(values)) {
    return [];
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") {
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function normalizeExtensionCommandArguments(
  values:
    | Array<{
        name?: unknown;
        required?: unknown;
        variadic?: unknown;
        description?: unknown;
      }>
    | undefined,
): ExtensionCommandArgumentHelpDescriptor[] {
  if (!Array.isArray(values)) {
    return [];
  }
  return values
    .map((value) => {
      const name = typeof value.name === "string" ? value.name.trim() : "";
      if (name.length === 0) {
        return null;
      }
      const normalized: ExtensionCommandArgumentHelpDescriptor = {
        name,
        required: value.required === true,
        variadic: value.variadic === true,
      };
      if (
        typeof value.description === "string" &&
        value.description.trim().length > 0
      ) {
        normalized.description = value.description.trim();
      }
      return normalized;
    })
    .filter(
      (entry): entry is ExtensionCommandArgumentHelpDescriptor =>
        entry !== null,
    );
}

function collectExtensionDefinitionsByCommand(
  commandDefinitions: RegisteredExtensionCommandDefinition[],
): Map<string, ExtensionCommandHelpDescriptor> {
  const definitionsByCommand = new Map<
    string,
    ExtensionCommandHelpDescriptor
  >();
  for (const definition of commandDefinitions) {
    const commandPath = normalizeExtensionCommandPath(definition.command);
    if (commandPath.length === 0) {
      continue;
    }
    const description =
      typeof definition.description === "string" &&
      definition.description.trim().length > 0
        ? definition.description.trim()
        : undefined;
    const intent =
      typeof definition.intent === "string" &&
      definition.intent.trim().length > 0
        ? definition.intent.trim()
        : undefined;
    definitionsByCommand.set(commandPath, {
      command: commandPath,
      action: normalizeExtensionCommandAction(commandPath, definition.action),
      description,
      intent,
      examples: normalizeExtensionCommandStringList(definition.examples),
      failure_hints: normalizeExtensionCommandStringList(
        definition.failure_hints,
      ),
      arguments: normalizeExtensionCommandArguments(definition.arguments),
      ...(definition.arguments_declared === true ? { arguments_declared: true as const } : {}),
      flags: [],
      tier: definition.tier ?? "standard",
      family: definition.family ?? "extensions",
      ...(definition.read_output === undefined ? {} : { read_output_declared: true }),
      ...publishReadOnlyDeclaration(definition),
      source: {
        layer: definition.layer,
        name: definition.name,
        package: definition.source_package,
        version: definition.source_version,
      },
    });
  }
  return definitionsByCommand;
}

function collectExtensionFlagsByCommand(
  flagRegistrations: RegisteredExtensionFlagDefinitions[],
): Map<string, FlagDefinition[]> {
  const flagsByCommand = new Map<string, FlagDefinition[]>();
  for (const registration of flagRegistrations) {
    const commandPath = normalizeExtensionCommandPath(
      registration.target_command,
    );
    if (commandPath.length === 0) {
      continue;
    }
    const existing = flagsByCommand.get(commandPath) ?? [];
    existing.push(...registration.flags);
    flagsByCommand.set(commandPath, existing);
  }
  return flagsByCommand;
}

function collectExtensionHelpCommandSet(
  commandHandlers: string[],
  definitionsByCommand: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
  flagsByCommand: ReadonlyMap<string, FlagDefinition[]>,
): Set<string> {
  const commandSet = new Set<string>();
  for (const commandPath of commandHandlers) {
    const normalized = normalizeExtensionCommandPath(commandPath);
    if (normalized.length > 0) {
      commandSet.add(normalized);
    }
  }
  for (const commandPath of definitionsByCommand.keys()) {
    commandSet.add(commandPath);
  }
  for (const commandPath of flagsByCommand.keys()) {
    commandSet.add(commandPath);
  }
  return commandSet;
}

/** Resolve the canonical nested command behind an auto-generated flattened
 * extension alias such as `csv-export export` -> `csv export`. Package authors
 * should not have to duplicate command metadata merely because a compatibility
 * alias was registered by the host package. */
function resolveFlattenedAliasDescriptor(
  commandPath: string,
  definitionsByCommand: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
  canonicalAliases: ReadonlyMap<string, string>,
): ExtensionCommandHelpDescriptor | undefined {
  const canonical = canonicalAliases.get(commandPath);
  return canonical ? definitionsByCommand.get(canonical) : undefined;
}

/** Implements collect extension command help descriptors for the public runtime surface of this module. */
export function collectExtensionCommandHelpDescriptors(
  commandHandlers: string[],
  commandDefinitions: RegisteredExtensionCommandDefinition[],
  flagRegistrations: RegisteredExtensionFlagDefinitions[],
  canonicalAliases: ReadonlyMap<string, string> = new Map(),
): Map<string, ExtensionCommandHelpDescriptor> {
  const definitionsByCommand =
    collectExtensionDefinitionsByCommand(commandDefinitions);
  const flagsByCommand = collectExtensionFlagsByCommand(flagRegistrations);
  const commandSet = collectExtensionHelpCommandSet(
    commandHandlers,
    definitionsByCommand,
    flagsByCommand,
  );
  const descriptors = new Map<string, ExtensionCommandHelpDescriptor>();
  const sortedCommands = [...commandSet].sort((left, right) =>
    left.localeCompare(right),
  );
  for (const commandPath of sortedCommands) {
    const definition =
      resolveFlattenedAliasDescriptor(
        commandPath,
        definitionsByCommand,
        canonicalAliases,
      ) ?? definitionsByCommand.get(commandPath);
    const flags =
      flagsByCommand.get(commandPath) ??
      (definition ? flagsByCommand.get(definition.command) : undefined) ??
      [];
    if (definition) {
      descriptors.set(commandPath, {
        ...definition,
        command: commandPath,
        flags,
      });
      continue;
    }
    descriptors.set(commandPath, {
      command: commandPath,
      action: normalizeExtensionCommandAction(commandPath, undefined),
      examples: [],
      failure_hints: [],
      arguments: [],
      flags,
      tier: "standard",
      family: "extensions",
    });
  }

  return descriptors;
}

function buildExtensionArgumentToken(
  argument: ExtensionCommandArgumentHelpDescriptor,
): string {
  const variadicSuffix = argument.variadic ? "..." : "";
  if (argument.required) {
    return `<${argument.name}${variadicSuffix}>`;
  }
  return `[${argument.name}${variadicSuffix}]`;
}

/** Implements apply dynamic extension arguments for the public runtime surface of this module. */
export function applyDynamicExtensionArguments(
  command: Command,
  descriptor: ExtensionCommandHelpDescriptor,
): void {
  for (const argument of descriptor.arguments) {
    command.argument(
      buildExtensionArgumentToken(argument),
      argument.description ?? "Extension argument.",
    );
  }
}

function normalizeDynamicExtensionOptionNames(
  definition: FlagDefinition,
): string[] | null {
  const visible = toOptionalBoolean(definition.visible);
  if (visible === false) {
    return null;
  }
  const longName = resolveExtensionLongFlagName(definition.long);
  const shortName = toNonEmptyFlagString(definition.short);
  const normalizedShort =
    shortName && shortName.startsWith("-") && !shortName.startsWith("--")
      ? shortName
      : null;
  const normalizedLong =
    longName && longName.startsWith("--") && longName.length > 2
      ? longName
      : null;
  const optionNames = [normalizedShort, normalizedLong].filter(
    (entry): entry is string => entry !== null,
  );
  return optionNames.length > 0 ? optionNames : null;
}

function formatDynamicExtensionOptionFlags(
  definition: FlagDefinition,
): string | null {
  const optionNames = normalizeDynamicExtensionOptionNames(definition);
  if (!optionNames) {
    return null;
  }
  const { value_name: valueName, value_arity: arity } = resolveExtensionFlagValueContract(definition);
  const optional = arity === "optional";
  const optionValueSuffix = valueName ? optional ? ` [${valueName}]` : ` <${valueName}>` : "";
  return `${optionNames.join(", ")}${optionValueSuffix}`;
}

function formatDynamicExtensionParseOptionFlags(
  definition: FlagDefinition,
): string | null {
  return formatDynamicExtensionOptionFlags(definition);
}

/** Describe required/disabled markers and raw defaults without seeding the parser. */
function formatDynamicExtensionOptionDescription(
  definition: FlagDefinition,
): string {
  const description =
    toNonEmptyFlagString(definition.description) ??
    "Extension-provided option.";
  const markers: string[] = [];
  if (toOptionalBoolean(definition.required) === true) {
    markers.push("required");
  }
  if (toOptionalBoolean(definition.enabled) === false) {
    markers.push("disabled");
  }
  const markerSuffix = markers.length > 0 ? ` [${markers.join(", ")}]` : "";
  // Keep defaults as discovery metadata. Commander defaults would seed its list
  // accumulator and prepend omitted-flag defaults to explicitly supplied values.
  const defaultSuffix = definition.default !== undefined
    ? ` (default: ${JSON.stringify(definition.default)})`
    : "";
  return `${description}${markerSuffix}${defaultSuffix}`;
}

/** True when an option of the command answers to the flag, under either of its names: `--estimate` stands beside `--estimated-minutes` (pm-dhe0wm). */
export function commandHasOption(command: Command, flag: string): boolean {
  return command.options.some((option) => option.long === flag || option.short === flag);
}

/** The option whose second name the flag takes, as `--estimate` is of `--estimated-minutes`. It keeps the value under its own key. */
export function optionBySecondName(command: Command, definition: Pick<FlagDefinition, "long">): Option | undefined {
  const longName = resolveExtensionLongFlagName(definition.long);
  return longName === null ? undefined : command.options.find((option) => option.short === longName);
}

/** The option an extension flag declares, read by the parser that will hold it; undefined when that refuses the spelling. */
function parseExtensionOption(definition: FlagDefinition): Option | undefined {
  const flags = formatDynamicExtensionParseOptionFlags(definition);
  if (!flags) return undefined;
  try {
    const option = new Option(flags, formatDynamicExtensionOptionDescription(definition));
    // Extension contracts declare their exact keys (for example noNotes).
    // Treat an absence filter as that declared switch, rather than inventing
    // a positive notes=true default when the caller supplied no filter.
    option.negate = false;
    // The parser derives this key while adding the option, and fails on a name such as `--size-`.
    option.attributeName();
    return option;
  } catch {
    return undefined;
  }
}

/**
 * The option an extension flag adds to the command. A flag whose spelling the parser refuses, or that takes a name the
 * command already answers to, adds none: the command must still start.
 */
function availableExtensionOption(command: Command, definition: FlagDefinition): Option | undefined {
  const option = parseExtensionOption(definition);
  return option === undefined || [option.short, option.long].some((name) => name != null && commandHasOption(command, name)) ? undefined : option;
}

/** Implements apply dynamic extension flag options for the public runtime surface of this module. */
export function applyDynamicExtensionFlagOptions(
  command: Command,
  definitions: FlagDefinition[],
): void {
  for (const definition of definitions) {
    const option = availableExtensionOption(command, definition);
    if (option === undefined) {
      continue;
    }
    if (definition.list !== true) {
      command.addOption(option);
      continue;
    }
    // Commander calls the accumulator with `undefined` for a bare switch, so a
    // repeatable boolean switch records each bare occurrence as `true`; list
    // flattening drops `undefined` and the handler would receive `[]`.
    command.addOption(
      option.argParser(
        (value: string | undefined, previous: unknown = []) => [
          ...(Array.isArray(previous) ? previous : [previous]),
          value ?? true,
        ],
      ),
    );
  }
}

/**
 * Builds the "Extension-provided flags" help block for only the definitions that
 * are NOT already rendered as real commander options on {@link command}. After
 * {@link applyDynamicExtensionFlagOptions} registers extension flags as first
 * class options, repeating them verbatim in an after-text block duplicated every
 * flag in `--help` output; this filters those already-listed flags out so the
 * block is emitted only when it carries flags the Options section does not.
 */
export function buildResidualDynamicExtensionFlagHelp(
  command: Command,
  definitions: FlagDefinition[],
): string | null {
  return buildDynamicExtensionFlagHelp(
    definitions.filter(
      (definition) => availableExtensionOption(command, definition) !== undefined,
    ),
  );
}

function buildDynamicExtensionHelpOptionSummary(
  definition: FlagDefinition,
): HelpOptionSummary | null {
  const flags = formatDynamicExtensionOptionFlags(definition);
  if (!flags) {
    return null;
  }
  const longName = resolveExtensionLongFlagName(definition.long);
  const shortName = toNonEmptyFlagString(definition.short);
  const normalizedLong =
    longName && longName.startsWith("--") && longName.length > 2
      ? longName
      : null;
  const normalizedShort =
    shortName && shortName.startsWith("-") && !shortName.startsWith("--")
      ? shortName
      : null;
  const value = resolveExtensionFlagValueContract(definition);
  const required = toOptionalBoolean(definition.required) === true;
  return {
    flags,
    long: normalizedLong,
    short: normalizedShort,
    description: formatDynamicExtensionOptionDescription(definition),
    takes_value: value.value_arity !== "none",
    value_required: value.value_arity === "required",
    value_name: value.value_name,
    variadic: false,
    required,
    aliases: [],
    alias_for: null,
    ...(definition.default !== undefined ? { default_value: definition.default } : {}),
    owner: "extension",
    ...withSdkOption(resolveExtensionFlagOptionKey(definition)),
  };
}

/** Publish the handler key only when the declaration has one (`--constructor` names an unsafe key and has none). */
function withSdkOption(key: string | null): { sdk_option?: string } {
  return key === null ? {} : { sdk_option: key };
}

/** Render inherited host-flag contract rows as help option rows marked `owner: "host"`. */
function toInheritedHelpOptionSummaries(
  command: string,
  contracts: CliFlagContract[],
): HelpOptionSummary[] {
  return enrichCliFlagInvocationContracts(command, contracts).map((row) => ({
    // Inherited host flags are switches or take one required value (toInheritedHostFlagContract).
    flags: `${row.short === undefined ? "" : `${row.short}, `}${row.takes_value ? `${row.flag} <${row.value_name as string}>` : row.flag}`,
    long: row.flag,
    short: row.short ?? null,
    description: row.description,
    takes_value: row.takes_value,
    value_required: row.value_required,
    value_name: row.takes_value ? (row.value_name as string) : null,
    variadic: false,
    required: false,
    aliases: [...(row.aliases ?? [])],
    alias_for: null,
    owner: "host",
  }));
}

/**
 * Host-owned flags an extension command accepts, as help option rows marked
 * `owner: "host"` (pm-gh1666). They come from the same declaration as the
 * command's `pm contracts` `inherited_flags`, so help never lists a flag the
 * command refuses.
 */
export function buildExtensionInheritedHelpOptionSummaries(
  descriptor: ExtensionCommandHelpDescriptor,
): HelpOptionSummary[] {
  return toInheritedHelpOptionSummaries(
    descriptor.command,
    resolveExtensionCommandInheritedFlagContracts({
      readOutput: descriptor.read_output_declared === true,
    }),
  );
}

/**
 * Host-owned flags a core command accepts beyond the options it declares, as
 * help option rows marked `owner: "host"` (pm-6vk110). They are the rows
 * `pm contracts --command <command> --flags-only --json` publishes as
 * `inherited_flags`, so help and contracts list the same host flags.
 */
export function buildCoreInheritedHelpOptionSummaries(
  command: string,
  options: readonly HelpOptionSummary[],
): HelpOptionSummary[] {
  const declared = options.flatMap((option) =>
    [option.long, option.short, ...option.aliases].filter((spelling): spelling is string => typeof spelling === "string"),
  );
  return toInheritedHelpOptionSummaries(
    command,
    resolveCoreCommandInheritedFlagContracts(command, declared, {
      expectHashAdmissible: isExpectHashAdmissibleAction(resolvePmCommandOperation(command)),
      expectHashCondition: expectHashAdmissionCondition(resolvePmCommandOperation(command)),
    }),
  );
}

/** Text help naming the host flags an extension command inherits and where their contract lives. */
export function buildExtensionInheritedFlagHelp(
  descriptor: ExtensionCommandHelpDescriptor,
): string {
  const flags = buildExtensionInheritedHelpOptionSummaries(descriptor).map(
    (summary) => summary.flags,
  );
  return [
    "",
    "Inherited host flags (delivered through context.global):",
    // A spelling can hold its own comma (-h, --help), so spellings are separated by a bar.
    `  ${flags.join(" | ")}`,
    `  Run pm contracts --command ${descriptor.command} --flags-only --json for each flag's owner and sdk_option key.`,
  ].join("\n");
}

/** Summarize the flags of an extension for structured help, without those the command had to skip. */
export function buildDynamicExtensionHelpOptionSummaries(
  descriptor: ExtensionCommandHelpDescriptor | undefined,
  command?: Command,
): HelpOptionSummary[] {
  if (!descriptor) {
    return [];
  }
  const summaries: HelpOptionSummary[] = [];
  const seen = new Set<string>();
  for (const definition of descriptor.flags) {
    if (command !== undefined && (parseExtensionOption(definition) === undefined || optionBySecondName(command, definition) !== undefined)) continue;
    const summary = buildDynamicExtensionHelpOptionSummary(definition);
    if (!summary || seen.has(summary.flags)) {
      continue;
    }
    seen.add(summary.flags);
    summaries.push(summary);
  }
  return summaries;
}

/** Implements merge help option summaries for the public runtime surface of this module. */
export function mergeHelpOptionSummaries(
  base: HelpOptionSummary[],
  extension: HelpOptionSummary[],
): HelpOptionSummary[] {
  if (extension.length === 0) {
    return base;
  }
  const merged = new Map(base.map((entry) => [entry.flags, entry]));
  for (const entry of extension) {
    const existing = merged.get(entry.flags);
    merged.set(entry.flags, existing
      ? {
          ...existing,
          ...(entry.default_value !== undefined ? { default_value: entry.default_value } : {}),
          ...(entry.owner === undefined ? {} : { owner: entry.owner }),
          ...(entry.sdk_option === undefined ? {} : { sdk_option: entry.sdk_option }),
        }
      : entry);
  }
  return [...merged.values()];
}

/** Implements build dynamic extension command metadata help for the public runtime surface of this module. */
export function buildDynamicExtensionCommandMetadataHelp(
  descriptor: ExtensionCommandHelpDescriptor,
): string | null {
  const lines: string[] = [];
  if (descriptor.intent) {
    lines.push(`Intent: ${descriptor.intent}`);
  }
  if (descriptor.action) {
    lines.push(`Action contract: ${descriptor.action}`);
  }
  if (descriptor.examples.length > 0) {
    lines.push("Examples:");
    for (const example of descriptor.examples) {
      lines.push(`  - ${example}`);
    }
  }
  if (descriptor.failure_hints.length > 0) {
    lines.push("Common failure hints:");
    for (const hint of descriptor.failure_hints) {
      lines.push(`  - ${hint}`);
    }
  }
  if (lines.length === 0) {
    return null;
  }
  return `\nExtension command metadata:\n  ${lines.join("\n  ")}`;
}

/** Implements command aliases for the public runtime surface of this module. */
export function commandAliases(command: Command): string[] {
  const commandRecord = command as unknown as {
    aliases?: () => string[];
    alias?: () => string | undefined;
    _aliases?: string[];
  };
  if (typeof commandRecord.aliases === "function") {
    return commandRecord
      .aliases()
      .map((value) => value.trim().toLowerCase())
      .filter((value) => value.length > 0);
  }
  if (typeof commandRecord.alias === "function") {
    const alias = commandRecord.alias();
    if (typeof alias === "string" && alias.trim().length > 0) {
      return [alias.trim().toLowerCase()];
    }
  }
  if (Array.isArray(commandRecord._aliases)) {
    return commandRecord._aliases
      .map((value) => value.trim().toLowerCase())
      .filter((value) => value.length > 0);
  }
  return [];
}

/** Implements find direct child command for the public runtime surface of this module. */
export function findDirectChildCommand(
  parent: Command,
  name: string,
): Command | null {
  const normalizedTarget = name.trim().toLowerCase();
  return (
    parent.commands.find((entry) => {
      if (entry.name().trim().toLowerCase() === normalizedTarget) {
        return true;
      }
      return commandAliases(entry).includes(normalizedTarget);
    }) ?? null
  );
}

/** Implements find command by path for the public runtime surface of this module. */
export function findCommandByPath(
  root: Command,
  pathParts: string[],
): Command | null {
  let current: Command = root;
  for (const part of pathParts) {
    const next = findDirectChildCommand(current, part);
    if (!next) {
      return null;
    }
    current = next;
  }
  return current;
}

const extensionCreatedCommands = new WeakSet<Command>();

/** Whether an extension registration created this command node, as opposed to augmenting a core command. */
export function isExtensionCreatedCommand(command: Command): boolean {
  return extensionCreatedCommands.has(command);
}

/** Implements ensure command path for the public runtime surface of this module. */
export function ensureCommandPath(
  root: Command,
  pathParts: string[],
): Command | null {
  if (pathParts.length === 0) {
    return null;
  }

  let current: Command = root;
  for (let index = 0; index < pathParts.length; index += 1) {
    const part = pathParts[index];
    if (index > 0 && PM_RELOCATED_COMMAND_ALIASES.some((entry) => entry.canonical === pathParts.join(" "))) current.enablePositionalOptions();
    const existing = findDirectChildCommand(current, part);
    if (existing) {
      current = existing;
      continue;
    }

    const created = current.command(part);
    extensionCreatedCommands.add(created);
    if (index < pathParts.length - 1) {
      created.description("Extension-provided command group.");
      // Without a handler, commander routes bare-group help through the error
      // channel, which the root configureOutput intentionally swallows — the
      // group would exit 0 in silence. Render help on stdout instead so agents
      // always get subcommand discovery. A later terminal registration for the
      // same path replaces this handler via Command.action().
      created.action(() => {
        created.help();
      });
    } else {
      created.description("Extension-provided command path.");
    }
    current = created;
  }

  return current;
}

/** Locate core leaves that a path would replace or extend; existing groups can host unique extension leaves. */
export function findExtensionCommandPathCollision(
  root: Command,
  pathParts: string[],
): { core_path: string; extension_path: string } | null {
  const extensionPath = pathParts.join(" ");
  const reservedLeaf = PM_RELOCATED_COMMAND_ALIASES.find((entry) =>
    extensionPath === entry.canonical || extensionPath.startsWith(`${entry.canonical} `));
  if (reservedLeaf) return { core_path: reservedLeaf.canonical, extension_path: extensionPath };
  let current = root;
  const traversed: string[] = [];
  for (const part of pathParts) {
    const existing = findDirectChildCommand(current, part);
    if (!existing) {
      return null;
    }
    traversed.push(part);
    const isGroup = existing.commands.length > 0 || PM_RELOCATED_COMMAND_ALIASES.some((entry) =>
      entry.canonical.startsWith(`${traversed.join(" ")} `));
    if (!extensionCreatedCommands.has(existing) &&
      (traversed.length === pathParts.length || !isGroup)) {
      return {
        core_path: traversed.join(" "),
        extension_path: pathParts.join(" "),
      };
    }
    current = existing;
  }
  return null;
}

/** Build an ownership-rich warning when an extension alias would shadow or graft beneath a core command. */
export function buildExtensionCommandCollisionWarning(
  root: Command,
  commandPath: string,
  aliases: ReadonlyMap<string, string>,
  descriptor: ExtensionCommandHelpDescriptor | undefined,
  hasHandler = false,
): string | null {
  const pathParts = commandPath.split(" ").filter((part) => part.length > 0);
  const collision = findExtensionCommandPathCollision(root, pathParts);
  const existingCommand = findCommandByPath(root, pathParts);
  const declaredFacet = PM_RELOCATED_COMMAND_ALIASES.some((alias) =>
    alias.canonical === commandPath && alias.alias === descriptor?.action &&
    !root.commands.some((command) => command.name() === alias.alias) &&
    (existingCommand === null || extensionCreatedCommands.has(existingCommand)));
  // Direct canonical paths intentionally augment core help with extension flags
  // and metadata while registerCommandPath preserves the core action handler.
  // Handler collisions remain refused; declared relocated facets retain their
  // existing registration contract only when core does not own their source or
  // destination. Metadata can augment an existing node, never preempt its creation.
  if (
    !collision ||
    (collision.core_path === commandPath && existingCommand !== null && !aliases.has(commandPath) && !hasHandler) ||
    (declaredFacet && !aliases.has(commandPath))
  ) {
    return null;
  }
  const extensionOwner =
    descriptor?.source?.package ??
    descriptor?.source?.name ??
    "unknown-extension";
  return (
    `extension_command_collision:${collision.extension_path}:` +
    `core_owner=pm-cli:${collision.core_path}:extension_owner=${extensionOwner}`
  );
}

/** Collect deterministic extension command paths while reporting and excluding aliases that collide with core ownership. */
export function collectSafeExtensionCommandPaths(
  root: Command,
  commandHandlers: readonly string[],
  descriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
  aliases: ReadonlyMap<string, string>,
  onCollision: (warning: string) => void,
): string[] {
  return [
    ...new Set([...commandHandlers, ...descriptors.keys()]),
  ]
    .filter((commandPath) => commandPath.trim().length > 0)
    .sort((left, right) => left.localeCompare(right))
    .filter((commandPath) => {
      const warning = buildExtensionCommandCollisionWarning(
        root,
        commandPath,
        aliases,
        descriptors.get(commandPath),
        commandHandlers.includes(commandPath),
      );
      if (!warning) return true;
      onCollision(warning);
      // Existing nodes receive help metadata only; registration never replaces their action.
      return !aliases.has(commandPath) && findCommandByPath(root, commandPath.split(" ")) !== null;
    });
}

/** Record and surface one extension collision with stable recovery guidance. */
export function reportExtensionCommandCollision(
  activationWarnings: string[],
  report: (message: string) => void,
  warning: string,
): void {
  activationWarnings.push(warning);
  report(
    `[pm] warning: ${warning}; core command preserved. Rename or namespace the extension command alias.`,
  );
}
