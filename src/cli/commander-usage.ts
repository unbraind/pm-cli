/**
 * @module cli/commander-usage
 *
 * Provides CLI runtime support for Commander Usage.
 */
import { Command } from "commander";
import {
  pathExists,
  resolveItemTypeRegistry,
  EXIT_CODE,
  getSettingsPath,
  resolvePmRoot,
  readSettings,
  resolveRegistrableExtensionCommands,
  resolveRuntimeFieldRegistry,
  getActiveExtensionRegistrations,
  locateItem,
  runActiveServiceOverride,
  levenshteinDistanceWithinLimit,
  ownValue,
} from "../sdk/runtime-primitives.js";
import { BUILTIN_ITEM_TYPE_VALUES } from "../types/index.js";
import { collectRuntimeFieldFlagCommandPaths } from "./runtime-field-commands.js";
import {
  PM_CORE_COMMAND_NAMES,
  resolveSubcommandFlagContractsForCommand,
  type CliFlagContract,
} from "../sdk/cli-contracts.js";
import { listNestedSubcommandFlagContractPaths } from "../sdk/cli-contracts/flag-contracts.js";
import {
  type CommanderGuidanceContext,
  formatCommanderErrorForDisplay,
  formatCommanderErrorForJson,
  projectLeanErrorEnvelope,
} from "./error-guidance.js";
import { normalizeHelpCommandPath } from "./help-content.js";
import { getCommandPath } from "./registration-helpers.js";
import {
  EXECUTABLE_COMMAND_ALIASES,
  findBootstrapCommandTokenIndex,
  normalizeBootstrapInvocation,
  parseBootstrapHelpRequest,
  parseBootstrapGlobalOptions,
  parseBootstrapCommandName,
  resolveLifecycleVerb,
} from "./bootstrap-args.js";
import {
  extractProvidedOptionFlags,
  normalizeLongFlag,
  renderPmCommand,
} from "./argv-utils.js";
import type { ExtensionCommandHelpDescriptor } from "./extension-command-help.js";
import { normalizeExtensionNameForMatch } from "./commands/extension/shared.js";
import { canonicalizeCommandSuggestions, rankCommandPaths, resolveMisnestedCommandPath } from "../sdk/agent/command-suggestions.js";
import { isCompatibleRecoveryFlag, renderMissingOptionRetry, resolveLifecycleVerbRecovery } from "../sdk/agent/command-recovery.js";
import { resolvePmCommandScopeArgs } from "../sdk/command-line.js";
import { attachOutputTokenAccounting } from "../sdk/output-token-accounting.js";
import { findPmNamespacedCommand, resolvePmCommandAlias, resolvePmCommandOperation } from "../sdk/cli-contracts/command-aliases.js";
import { redactRefusalArgv } from "./runtime/refusal-credential-redaction.js";
import { redactUrlCredentialsInText } from "../sdk/command-line.js";
import type { LinkedResourceValueListRecovery } from "./linked-resource-value-list.js";

/** Supported values accepted by the builtin type help contract. */
export const BUILTIN_TYPE_HELP_VALUES = BUILTIN_ITEM_TYPE_VALUES.join("|");

const OPTIONAL_PACKAGE_INSTALL_HINTS: Record<string, string> = {
  calendar: "calendar",
  cal: "calendar",
  reindex: "search-advanced",
  "search-advanced": "search-advanced",
  guide: "guide-shell",
  completion: "guide-shell",
  templates: "templates",
  "test-runs": "linked-test-adapters",
  beads: "beads",
  todos: "todos",
};

const SEMANTIC_UNKNOWN_OPTION_SUGGESTIONS: Record<
  string,
  Record<string, string[]>
> = {
  comments: {
    "--body": ["--add"],
    "--text": ["--add"],
    "--comment": ["--add"],
  },
  notes: {
    "--body": ["--add"],
    "--text": ["--add"],
    "--note": ["--add"],
  },
  learnings: {
    "--body": ["--add"],
    "--text": ["--add"],
    "--learning": ["--add"],
  },
  // pm update / pm create now accept --add-tags natively, so the singular
  // --add-tag and the old "--tag" mistype still need to be redirected at the
  // canonical additive flag (not at --tags, which would silently replace).
  update: {
    "--add-tag": ["--add-tags"],
    "--remove-tag": ["--remove-tags"],
    "--tag": ["--tags"],
  },
  create: {
    "--add-tag": ["--add-tags"],
    "--tag": ["--tags"],
  },
};

const SCHEMA_SUBCOMMAND_VALUES = [
  "add-field",
  "add-fields",
  "add-status",
  "add-type",
  "apply-preset",
  "list",
  "list-fields",
  "remap-status",
  "remove-field",
  "remove-status",
  "remove-type",
  "rename-field",
  "rename-type",
  "show",
  "show-field",
  "show-status",
] as const;

function getSemanticUnknownOptionSuggestions(
  commandName: string,
  unknownOption: string,
): string[] {
  const commandSuggestions = ownValue(SEMANTIC_UNKNOWN_OPTION_SUGGESTIONS, commandName);
  if (!commandSuggestions) {
    return [];
  }
  const normalizedUnknown = normalizeLongFlag(unknownOption);
  for (const [flag, suggestions] of Object.entries(commandSuggestions)) {
    if (normalizeLongFlag(flag) === normalizedUnknown) {
      return suggestions;
    }
  }
  return [];
}

/** Documents the commander usage context payload exchanged by command, SDK, and package integrations. */
export interface CommanderUsageContext extends CommanderGuidanceContext {
  /** Normalized invocation retained for recovery and transport accounting. */
  normalizedInvocationArgs: string[];
  /** Human-readable explanation suitable for logs and agent-facing output. */
  message: string;
  /** Value that configures or reports command name for this contract. */
  commandName: string | undefined;
  /** Value that configures or reports allowed types for this contract. */
  allowedTypes: string;
}

/** Bounded extension activation failure appended to unknown-command guidance. */
export interface CommanderExtensionFailure {
  /** Extension resolution layer that produced the failure. */
  layer: string;
  /** Installed extension identity. */
  name: string;
  /** Actionable activation error without raw extension state. */
  error: string;
  /** Whether this failed extension statically declares the attempted command. */
  declared_command_match?: boolean;
  /** Bounded repair and diagnostic commands. */
  recovery_commands?: string[];
}

/** Append extension activation failures to text or JSON Commander usage output. */
export function appendCommanderExtensionFailures(
  renderedUsage: string,
  json: boolean,
  rawFailures: CommanderExtensionFailure[],
): string {
  if (rawFailures.length === 0) {
    return renderedUsage;
  }
  // Failures are appended after the guidance was redacted, and they can name a
  // credential-bearing tracker path, so they pass the same text rule (pm-nhauur).
  const failures = rawFailures.map((entry) => ({
    ...entry,
    name: redactUrlCredentialsInText(entry.name),
    error: redactUrlCredentialsInText(entry.error),
    ...(entry.recovery_commands ? { recovery_commands: entry.recovery_commands.map(redactUrlCredentialsInText) } : {}),
  }));
  if (json) {
    const primaryFailure = failures.find(
      (entry) => entry.declared_command_match === true,
    );
    const { token_accounting: priorAccounting, ...usage } = JSON.parse(renderedUsage) as Record<string, unknown>;
    const enriched = {
        ...usage,
        ...(primaryFailure
          ? {
              extension_command_failure: {
                code: "extension_command_activation_failed",
                extension: primaryFailure.name,
                layer: primaryFailure.layer,
                error: primaryFailure.error,
                recovery_commands: primaryFailure.recovery_commands ?? [],
              },
            }
          : {}),
        failed_extensions: failures,
      };
    return JSON.stringify(
      priorAccounting === undefined ? enriched : attachOutputTokenAccounting(enriched, (value) => `${JSON.stringify(value, null, 2)}\n`),
      null,
      2,
    );
  }
  const details = failures
    .map((entry) => `- ${entry.layer}:${entry.name}: ${entry.error}`)
    .join("\n");
  const primaryFailure = failures.find(
    (entry) => entry.declared_command_match === true,
  );
  if (!primaryFailure) {
    return `${renderedUsage}\nExtension activation failures:\n${details}`;
  }
  const recovery = (primaryFailure.recovery_commands ?? [])
    .map((command) => `- ${command}`)
    .join("\n");
  return `Extension command unavailable: ${primaryFailure.layer}:${primaryFailure.name}\n${primaryFailure.error}${recovery.length > 0 ? `\nRecovery:\n${recovery}` : ""}\n\n${renderedUsage}\nExtension activation failures:\n${details}`;
}

/** Resolve the unknown command token from help or ordinary invocation syntax. */
export function resolveUnknownCommanderToken(invocationArgv: string[]): string {
  const helpRequest = parseBootstrapHelpRequest(invocationArgv);
  return (
    helpRequest.commandPathTokens[0] ??
    parseBootstrapCommandName(invocationArgv) ??
    "<command>"
  );
}

/** Implements collect runtime command paths for the public runtime surface of this module. */
export function collectRuntimeCommandPaths(
  root: Command,
  extensionDescriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
): string[] {
  const commandPaths = new Set<string>();
  const queue: Command[] = [...root.commands];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      continue;
    }
    const normalizedPath = normalizeHelpCommandPath(getCommandPath(current));
    const hasInternalSegment = normalizedPath
      .split(" ")
      .some((segment) => segment.startsWith("_"));
    if (normalizedPath.length > 0 && !hasInternalSegment) {
      commandPaths.add(normalizedPath);
    }
    queue.push(...current.commands);
  }
  for (const descriptorPath of extensionDescriptors.keys()) {
    const normalizedPath = normalizeHelpCommandPath(descriptorPath);
    const hasInternalSegment = normalizedPath
      .split(" ")
      .some((segment) => segment.startsWith("_"));
    if (normalizedPath.length > 0 && !hasInternalSegment) {
      commandPaths.add(normalizedPath);
    }
  }
  return [...commandPaths].sort((left, right) => left.localeCompare(right));
}

/** Implements score command path match for the public runtime surface of this module. */
export function scoreCommandPathMatch(
  commandPath: string,
  queryToken: string,
): number {
  const normalizedPath = commandPath.trim().toLowerCase();
  const normalizedToken = queryToken.trim().toLowerCase();
  if (normalizedToken.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  const pathSegments = normalizedPath.split(" ");
  if (normalizedPath === normalizedToken) {
    return 0;
  }
  if (pathSegments.includes(normalizedToken)) {
    return 1;
  }
  if (pathSegments.some((segment) => segment.startsWith(normalizedToken))) {
    return 2;
  }
  if (normalizedPath.includes(normalizedToken)) {
    return 3;
  }
  // Fall back to edit distance so transposition/typo cases (e.g. "lst" -> "list") still rank.
  const maxDistance = normalizedToken.length >= 5 ? 2 : 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const segment of pathSegments) {
    const distance = levenshteinDistanceWithinLimit(
      segment,
      normalizedToken,
      maxDistance,
    );
    if (distance !== null) {
      bestDistance = Math.min(bestDistance, distance);
    }
  }
  if (Number.isFinite(bestDistance)) {
    return 4 + bestDistance;
  }
  return Number.POSITIVE_INFINITY;
}

function toComparableFlag(flag: string): string {
  return normalizeLongFlag(flag).slice(2).replace(/-/g, "");
}

function renderAttemptedCommand(argv: string[]): string {
  return renderPmCommand(argv);
}

function resolveOptionalPackageInstallHint(commandPath: string): { packageAlias: string; canonicalPath: string; installCommand: string } | null {
  const canonicalPath = resolvePmCommandAlias(commandPath)?.canonical ?? ownValue(EXECUTABLE_COMMAND_ALIASES, commandPath) ?? commandPath;
  const topLevel = canonicalPath.split(" ")[0]?.trim().toLowerCase();
  if (!topLevel) {
    return null;
  }
  const packageAlias = ownValue(OPTIONAL_PACKAGE_INSTALL_HINTS, topLevel);
  if (!packageAlias) {
    return null;
  }
  return { packageAlias, canonicalPath, installCommand: `pm package install ${packageAlias} --project` };
}

function normalizePackageCommandAliasToken(value: string): string {
  let normalized = normalizeExtensionNameForMatch(value);
  // Strip outer package/source prefixes and then the pm- package stem so scoped
  // and builtin package guesses converge on the exported command alias.
  for (const prefix of ["@unbrained/", "builtin-", "pm-"]) {
    if (normalized.startsWith(prefix)) {
      normalized = normalized.slice(prefix.length);
    }
  }
  return normalized;
}

function collectInstalledPackageCommandPathHints(
  unknownToken: string,
  extensionDescriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
): string[] {
  const normalizedUnknown = normalizePackageCommandAliasToken(unknownToken);
  if (normalizedUnknown.length === 0) {
    return [];
  }
  const hints: string[] = [];
  for (const descriptor of extensionDescriptors.values()) {
    const identifiers = new Set<string>();
    const source = descriptor.source;
    if (source) {
      for (const identifier of [source.name, source.package]) {
        const normalizedIdentifier = normalizePackageCommandAliasToken(
          identifier ?? "",
        );
        if (normalizedIdentifier.length > 0) {
          identifiers.add(normalizedIdentifier);
        }
      }
    }
    if (identifiers.size === 0) {
      continue;
    }
    const matches = [...identifiers].some(
      (identifier) =>
        identifier === normalizedUnknown ||
        identifier.includes(normalizedUnknown) ||
        normalizedUnknown.includes(identifier),
    );
    if (matches) {
      hints.push(descriptor.command);
    }
  }
  return [...new Set(hints)].sort((left, right) => left.localeCompare(right));
}

function collectKnownLongFlags(
  commandName: string | undefined,
  contractsOverride?: CliFlagContract[],
): string[] {
  const flags = new Set<string>();
  const contracts =
    contractsOverride ?? resolveSubcommandFlagContractsForCommand(commandName);
  for (const contract of contracts) {
    if (contract.flag.startsWith("--")) {
      flags.add(normalizeLongFlag(contract.flag));
    }
    for (const alias of contract.aliases ?? []) {
      if (alias.startsWith("--")) {
        flags.add(normalizeLongFlag(alias));
      }
    }
  }
  return [...flags].sort((left, right) => left.localeCompare(right));
}

function suggestNearestLongFlags(
  unknownOption: string,
  knownFlags: string[],
): string[] {
  if (!unknownOption.startsWith("--")) {
    return [];
  }
  const unknownComparable = toComparableFlag(unknownOption);
  if (unknownComparable.length === 0) {
    return [];
  }
  const maxDistance = unknownComparable.length >= 8 ? 2 : 1;
  // rank 0 = abbreviation/prefix match (e.g. --desc -> --description), rank 1 = edit-distance typo.
  const candidates: Array<{ flag: string; rank: number; distance: number }> =
    [];
  for (const flag of knownFlags) {
    const flagComparable = toComparableFlag(flag);
    if (flagComparable === unknownComparable) {
      continue;
    }
    if (
      unknownComparable.length >= 3 &&
      flagComparable.startsWith(unknownComparable)
    ) {
      candidates.push({
        flag,
        rank: 0,
        distance: flagComparable.length - unknownComparable.length,
      });
      continue;
    }
    const distance = levenshteinDistanceWithinLimit(
      unknownComparable,
      flagComparable,
      maxDistance,
    );
    if (distance === null || distance <= 0) {
      continue;
    }
    candidates.push({ flag, rank: 1, distance });
  }
  return candidates
    .sort((left, right) => {
      if (left.rank !== right.rank) {
        return left.rank - right.rank;
      }
      if (left.distance !== right.distance) {
        return left.distance - right.distance;
      }
      return left.flag.localeCompare(right.flag);
    })
    .map((entry) => entry.flag)
    .slice(0, 3);
}

let crossCommandFlagIndexCache: Map<string, string[]> | undefined;

// Alias/shortcut command names that duplicate a canonical command. Excluding them
// keeps cross-command flag hints focused on the primary commands an agent should use.
const CROSS_COMMAND_FLAG_EXCLUSIONS = new Set<string>([
  "ctx",
  "packages",
  "list-draft",
  "list-open",
  "list-in-progress",
  "list-blocked",
  "list-closed",
  "list-canceled",
  "start-task",
  "pause-task",
  "close-task",
  "help",
]);

// Index of long flag -> command names that accept it (in declaration order), so an
// unknown flag on one command can be recognised as valid elsewhere (e.g. --type is
// rejected on test-all but valid on create/list). Built once from core command contracts.
function getCrossCommandFlagIndex(): Map<string, string[]> {
  if (crossCommandFlagIndexCache) {
    return crossCommandFlagIndexCache;
  }
  const index = new Map<string, string[]>();
  for (const command of PM_CORE_COMMAND_NAMES) {
    if (CROSS_COMMAND_FLAG_EXCLUSIONS.has(command)) {
      continue;
    }
    for (const flag of collectKnownLongFlags(command)) {
      const commands = index.get(flag) ?? [];
      commands.push(command);
      index.set(flag, commands);
    }
  }
  // A nested subcommand (files lookup) names where a flag no top-level command declares is accepted,
  // so it reads declared_elsewhere instead of declared_nowhere; top-level answers are unchanged (pm-9ke7h9).
  const nested = new Map<string, string[]>();
  for (const command of listNestedSubcommandFlagContractPaths()) {
    for (const flag of collectKnownLongFlags(command)) {
      if (index.has(flag)) continue;
      nested.set(flag, [...(nested.get(flag) ?? []), command]);
    }
  }
  for (const [flag, commands] of nested) index.set(flag, commands);
  crossCommandFlagIndexCache = index;
  return crossCommandFlagIndexCache;
}

/**
 * Command paths the installed, enabled packages contribute, read from extension
 * discovery rather than activation: a package activates only for its own
 * commands, so pm close never activates the calendar or templates package whose
 * paths a field may live on. --no-extensions contributes none (Codex review
 * round 2 of PR #1813).
 */
async function resolveContributedCommandPaths(
  pmRoot: string,
  settings: Awaited<ReturnType<typeof readSettings>>,
  noExtensions: boolean,
): Promise<ReadonlySet<string>> {
  try {
    // Discovery plus the policy check activation applies (blocked_commands under enforce).
    return new Set(await resolveRegistrableExtensionCommands({ pmRoot, settings, cwd: process.cwd(), noExtensions }));
  } catch {
    // A discovery failure (an extension entry removed mid-scan) omits package paths only;
    // the workspace types and core field paths of the refusal stay (CodeRabbit review of PR #1813).
    return new Set();
  }
}

/**
 * Keep the runtime field paths this invocation can reach: core commands, and
 * package commands (templates save, calendar) only when an installed, enabled
 * package contributes them, as the parser registers field flags only on paths
 * it finds (pm-89egb3).
 */
function filterReachableRuntimeFieldPaths(
  runtimeFieldFlags: ReadonlyMap<string, readonly string[]>,
  contributedCommands: ReadonlySet<string>,
): Map<string, string[]> {
  const reachable = (path: string): boolean => {
    const root = path.split(" ", 1)[0];
    return PM_CORE_COMMAND_NAMES.some((name) => name === root) || contributedCommands.has(path);
  };
  return new Map([...runtimeFieldFlags].map(([flag, paths]) => [flag, paths.filter(reachable)]));
}

/**
 * Whether bootstrap normalization leaves a field flag spelling as typed on a
 * command path. It runs before workspace field flags register, so a spelling it
 * reads as a typo or alias of a built-in flag (--titel for --title) never
 * reaches the field there, and recovery must not name that path (pm-89egb3;
 * Codex review round 13 of PR #1813; the shadowing itself is pm-v2zrkn).
 */
function bootstrapKeepsFlagSpelling(commandPath: string, spelling: string): boolean {
  return normalizeBootstrapInvocation([...commandPath.split(" "), spelling, "value"]).argv.includes(spelling);
}

/** Rank accepting commands by shared flags, then deduplicate their canonical alias targets. */
function findOtherCommandsForFlag(
  unknownOption: string,
  currentCommand: string | undefined,
  runtimeFieldFlags: ReadonlyMap<string, readonly string[]>,
): string[] {
  if (!unknownOption.startsWith("--")) {
    return [];
  }
  // Static owners match the bootstrap-normalized spelling. A runtime schema field
  // flag is absent from the static contracts, so the workspace field registry names
  // its paths, matched by the exact registered spelling: bootstrap leaves an
  // undeclared spelling (--escape_class) as typed. Both owner lists are merged, so
  // a static owner elsewhere never hides a write path that registers the field
  // (pm-89egb3; Codex review round 2 of PR #1813).
  // An attached value (--escape-class=high) is not part of the registered spelling.
  const spelling = unknownOption.split("=", 1)[0]!;
  const runtimeOwners = (runtimeFieldFlags.get(spelling) ?? []).filter(
    (command) => !CROSS_COMMAND_FLAG_EXCLUSIONS.has(command) && bootstrapKeepsFlagSpelling(command, spelling),
  );
  const commands = [
    ...new Set([
      ...(getCrossCommandFlagIndex().get(normalizeLongFlag(unknownOption)) ?? []),
      ...runtimeOwners,
    ]),
  ];
  if (commands.length === 0) {
    return [];
  }
  const normalizedCurrent = currentCommand?.trim().toLowerCase();
  const currentFlags = new Set(collectKnownLongFlags(normalizedCurrent));
  const ranked = commands
    .filter((command) => command !== normalizedCurrent)
    .map((command) => ({
      command,
      sharedFlagCount: collectKnownLongFlags(command).filter((flag) =>
        currentFlags.has(flag),
      ).length,
    }))
    .sort((left, right) =>
      left.sharedFlagCount !== right.sharedFlagCount
        ? right.sharedFlagCount - left.sharedFlagCount
        : left.command.localeCompare(right.command),
    )
    .map(({ command }) => command);
  return [...new Set([...sameFamilySubcommandsForFlag(unknownOption, normalizedCurrent), ...ranked].map((command) => resolvePmCommandAlias(command)?.canonical ?? command))];
}

/**
 * The current command's own subcommands that declare the flag, in
 * contract-table order and first (the caller maps them to canonical paths): a flag moved off a parent (files --scope) names its leaf (item files
 * lookup) ahead of unrelated commands that share the spelling (Codex review
 * round 5 of PR #1807).
 */
function sameFamilySubcommandsForFlag(unknownOption: string, currentCommand: string | undefined): string[] {
  if (currentCommand === undefined) return [];
  // packages is Commander's alias of package, whose lifecycle paths carry the nested flag tables.
  const root = resolvePmCommandOperation(currentCommand).split(" ", 1)[0]!.replace(/^packages$/u, "package");
  const flag = normalizeLongFlag(unknownOption);
  return listNestedSubcommandFlagContractPaths().filter(
    (path) => path.split(" ", 1)[0] === root && collectKnownLongFlags(path).includes(flag),
  );
}

function rewriteUnknownOptionArgv(
  argv: string[],
  unknownOption: string,
  replacementFlag: string,
): string[] | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      continue;
    }
    const equalsIndex = token.indexOf("=");
    const key = equalsIndex >= 0 ? token.slice(0, equalsIndex) : token;
    if (normalizeLongFlag(key) !== normalizeLongFlag(unknownOption)) {
      continue;
    }
    const next = [...argv];
    next[index] =
      equalsIndex >= 0
        ? `${replacementFlag}${token.slice(equalsIndex)}`
        : replacementFlag;
    return next;
  }
  return undefined;
}

/** Score runtime paths and compatibility aliases together, retaining each available target's best match. */
function scoreRuntimeCommandCandidates(params: {
  commandPaths: string[];
  normalizedUnknown: string;
  primaryToken: string;
}): string[] {
  const commandPathSet = new Set(params.commandPaths);
  /** Compare the full attempted path and its first token using the same bounded spelling score. */
  const scoreAgainstUnknown = (candidatePath: string): number =>
    Math.min(
      scoreCommandPathMatch(candidatePath, params.normalizedUnknown),
      params.primaryToken !== params.normalizedUnknown
        ? scoreCommandPathMatch(candidatePath, params.primaryToken)
        : Number.POSITIVE_INFINITY,
    );
  const scoresByCommandPath = new Map<string, number>();
  /** Keep only finite matches for installed command paths and preserve the strongest alias score. */
  const recordCandidateScore = (commandPath: string, score: number): void => {
    if (!Number.isFinite(score) || !commandPathSet.has(commandPath)) {
      return;
    }
    const existing = scoresByCommandPath.get(commandPath);
    if (existing === undefined || score < existing) {
      scoresByCommandPath.set(commandPath, score);
    }
  };
  for (const commandPath of params.commandPaths) {
    recordCandidateScore(commandPath, scoreAgainstUnknown(commandPath));
  }
  for (const [aliasToken, canonicalPath] of Object.entries(
    EXECUTABLE_COMMAND_ALIASES,
  )) {
    if (aliasToken === "read") {
      continue;
    }
    recordCandidateScore(canonicalPath, scoreAgainstUnknown(aliasToken));
  }
  return [...scoresByCommandPath.entries()]
    .sort(([leftPath, leftScore], [rightPath, rightScore]) =>
      leftScore !== rightScore
        ? leftScore - rightScore
        : leftPath.localeCompare(rightPath),
    )
    .map(([commandPath]) => commandPath);
}

/** Prefer an exact declared alias when its target exists, then combine semantic, spelling and package hints. */
function resolveUnknownCommandCandidates(params: {
  commandPaths: string[];
  normalizedUnknown: string;
  primaryToken: string;
  extensionDescriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>;
}): string[] {
  const exactAlias = resolvePmCommandAlias(params.normalizedUnknown);
  const semanticCandidates = rankCommandPaths(
    params.commandPaths,
    params.primaryToken,
  );
  const rankedCandidates = scoreRuntimeCommandCandidates(params);
  const installedPackageCandidates = collectInstalledPackageCommandPathHints(
    params.primaryToken,
    params.extensionDescriptors,
  ).filter((commandPath) => params.commandPaths.includes(commandPath));
  return canonicalizeCommandSuggestions([
    ...(exactAlias && params.commandPaths.includes(exactAlias.canonical) ? [exactAlias.canonical_argv.join(" ")] : []),
    ...semanticCandidates,
    ...rankedCandidates,
    ...installedPackageCandidates,
  ], params.commandPaths, params.primaryToken).filter((path) => !params.normalizedUnknown.includes(" ") || path !== params.normalizedUnknown);
}

/**
 * Map a singular or plural slip of a command noun (`pm extensions list`) to the
 * command it meant (`package list`, pm-gh1777): the inflected noun resolves
 * through a command or alias to a canonical root, then the operands typed after
 * it extend that root while they name a command or a visible alias beneath it.
 */
function resolveInflectedCommandPath(
  normalizedUnknown: string,
  invocationArgv: readonly string[],
  commandPaths: readonly string[],
): string | undefined {
  const [primary, ...typedRest] = normalizedUnknown.split(" ");
  // A typed noun that is already a command or an alias is ranked by the alias-aware scorer instead.
  if (commandPaths.includes(primary) || resolvePmCommandAlias(primary) !== undefined) return undefined;
  const variant = primary.endsWith("s") ? primary.slice(0, -1) : `${primary}s`;
  const alias = resolvePmCommandAlias(variant);
  const root = alias && commandPaths.includes(alias.canonical) ? alias.canonical : commandPaths.includes(variant) ? variant : undefined;
  if (root === undefined) return undefined;
  let path = root;
  // A package root takes its verb with the lifecycle grammar (`--ref v1 list`); other roots follow host-option arity.
  const followingOperands = ["package", "packages", "extension"].includes(root)
    ? [resolveLifecycleVerb(collectTokensAfterCommand(invocationArgv)) ?? ""].filter((token) => token.length > 0)
    : collectInvocationOperandsAfterCommand(invocationArgv, typedRest.length);
  for (const operand of [...typedRest, ...followingOperands]) {
    const next = `${path} ${operand}`;
    const nextAlias = resolvePmCommandAlias(next);
    if (!commandPaths.includes(next) && !(nextAlias !== undefined && !nextAlias.hidden && commandPaths.includes(nextAlias.canonical))) break;
    path = next;
  }
  return path;
}

/**
 * Order the paths an unknown command suggests: a misnested or inflected path
 * first (it also becomes the executable retry), then the ranked candidates, or
 * the top-level namespaces when nothing concrete matched.
 */
function rankUnknownCommandSuggestions(
  normalizedUnknown: string,
  invocationArgv: readonly string[],
  commandPaths: string[],
  combinedCandidates: string[],
): { misnestedPath: string | undefined; hasConcreteCandidates: boolean; suggestedPaths: string[] } {
  const inflectedPath = resolveInflectedCommandPath(normalizedUnknown, invocationArgv, commandPaths);
  const misnestedPath = resolveMisnestedCommandPath(normalizedUnknown, commandPaths) ?? inflectedPath;
  const hasConcreteCandidates = combinedCandidates.length > 0 || inflectedPath !== undefined;
  const fallback = hasConcreteCandidates ? [] : canonicalizeCommandSuggestions(resolveUnknownCommandFallbacks(commandPaths), commandPaths);
  const suggestedPaths = [...new Set([
    ...(misnestedPath ? [misnestedPath] : []),
    ...(combinedCandidates.length > 0 ? combinedCandidates : fallback),
  ])].slice(0, 3);
  return { misnestedPath, hasConcreteCandidates, suggestedPaths };
}

/** The raw tokens an invocation typed after its command token. */
function collectTokensAfterCommand(invocationArgv: readonly string[]): string[] {
  const index = findBootstrapCommandTokenIndex([...invocationArgv]);
  return index === undefined ? [] : invocationArgv.slice(index + 1);
}

/**
 * The command operands an invocation typed after its command token, found with the
 * bootstrap scanner so host flags and their values (`--json`, `--author <name>`)
 * are skipped rather than ending the path or being read as the command.
 */
function collectInvocationOperandsAfterCommand(invocationArgv: readonly string[], skip: number): string[] {
  const operands: string[] = [];
  let index = findBootstrapCommandTokenIndex([...invocationArgv]);
  while (index !== undefined) {
    const offset = findBootstrapCommandTokenIndex(invocationArgv.slice(index + 1));
    index = offset === undefined ? undefined : index + 1 + offset;
    if (index !== undefined) operands.push(invocationArgv[index]);
  }
  return operands.slice(skip);
}

/** Offer each installed top-level namespace once when no concrete command candidate matches. */
function resolveUnknownCommandFallbacks(commandPaths: string[]): string[] {
  const topLevel = [
    ...new Set(
      commandPaths
        .map((commandPath) => commandPath.split(" ")[0])
        .filter((segment) => segment.length > 0),
    ),
  ];
  return topLevel.sort((left, right) => left.localeCompare(right));
}

/** Put concrete help targets first; otherwise lead with complete runtime discovery before fallback namespaces. */
function buildUnknownCommandExamples(
  suggestedPaths: string[],
  hasConcreteCandidates: boolean,
): string[] {
  const suggestedExamples = suggestedPaths.map((path) => `pm ${path} --help`);
  if (hasConcreteCandidates) {
    return [...new Set([...suggestedExamples, "pm --help --all"])];
  }
  return [...new Set(["pm --help --all", ...suggestedExamples])];
}

/** Recover the namespace prefix omitted by Commander's leaf-token refusal, without consuming operands. */
function resolveUnknownCommandPath(token: string, invocationArgv: readonly string[], commandPaths: readonly string[]): string {
  let commandIndex = findBootstrapCommandTokenIndex([...invocationArgv]);
  const path: string[] = [];
  while (commandIndex !== undefined) {
    path.push(invocationArgv[commandIndex]);
    if (invocationArgv[commandIndex] === token) return path.join(" ");
    if (!commandPaths.includes(path.join(" "))) return token;
    const offset = findBootstrapCommandTokenIndex(invocationArgv.slice(commandIndex + 1));
    commandIndex = offset === undefined ? undefined : commandIndex + 1 + offset;
  }
  return token;
}

/** Retain the selected tracker and explicit extension suppression when replaying canonical help. */
function buildCanonicalHelpRetryArgs(
  canonicalPath: string | undefined,
  invocationArgv: readonly string[],
): string[] | undefined {
  if (!canonicalPath) return undefined;
  const bootstrapGlobal = parseBootstrapGlobalOptions([...invocationArgv]);
  return [
    ...resolvePmCommandScopeArgs(bootstrapGlobal),
    ...canonicalPath.split(" "), "--help",
  ];
}

/** Build inspection-only recovery from installed commands, preserving tracker scope and explicit extension policy in executable retries. */
export function buildUnknownCommandGuidanceFromRuntime(
  rawMessage: string,
  root: Command,
  extensionDescriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
  invocationArgv: readonly string[] = [],
): CommanderGuidanceContext | undefined {
  const unknownCommandMatch = rawMessage.match(/unknown command '([^']+)'/i);
  if (!unknownCommandMatch || typeof unknownCommandMatch[1] !== "string") {
    return undefined;
  }
  const commandPaths = collectRuntimeCommandPaths(root, extensionDescriptors);
  const unknownPath = resolveUnknownCommandPath(unknownCommandMatch[1], invocationArgv, commandPaths);
  const normalizedUnknown = normalizeHelpCommandPath(unknownPath);
  if (normalizedUnknown.length === 0) {
    return undefined;
  }
  if (commandPaths.length === 0) {
    return undefined;
  }

  const lifecycleRecovery = resolveLifecycleVerbRecovery(normalizedUnknown, commandPaths);
  if (lifecycleRecovery) {
    const retryArgs = buildCanonicalHelpRetryArgs("update", invocationArgv)!;
    const bootstrapArgs = retryArgs.slice(0, -2);
    return {
      suggestedRetryCommand: renderPmCommand(retryArgs),
      suggestedRetryArgs: retryArgs,
      unknownCommandExamples: [renderPmCommand(retryArgs), ...lifecycleRecovery.examples.map((args) => renderPmCommand([...bootstrapArgs, ...args]))],
      unknownCommandNextSteps: lifecycleRecovery.nextSteps,
    };
  }

  const optionalPackageHint = resolveOptionalPackageInstallHint(normalizedUnknown);
  if (optionalPackageHint && !commandPaths.includes(optionalPackageHint.canonicalPath.split(" ")[0])) {
    return {
      unknownCommandExamples: [optionalPackageHint.installCommand, `pm ${optionalPackageHint.canonicalPath} --help`, "pm --help --all"],
      unknownCommandNextSteps: [`"${normalizedUnknown}" is provided by the "${optionalPackageHint.packageAlias}" package. Install it with: ${optionalPackageHint.installCommand}. Command after installation: pm ${optionalPackageHint.canonicalPath}.`],
      suggestedRetryCommand: optionalPackageHint.installCommand,
    };
  }
  const primaryToken = normalizedUnknown.split(" ")[0];
  // Executable aliases are scored against their canonical runtime command, so a
  // typo of an alias still points at the command path that would actually run.
  const combinedCandidates = resolveUnknownCommandCandidates({
    commandPaths,
    normalizedUnknown,
    primaryToken,
    extensionDescriptors,
  });
  const { misnestedPath, hasConcreteCandidates, suggestedPaths } = rankUnknownCommandSuggestions(
    normalizedUnknown,
    invocationArgv,
    commandPaths,
    combinedCandidates,
  );
  const retryArgs = buildCanonicalHelpRetryArgs(misnestedPath, invocationArgv);
  const examples = buildUnknownCommandExamples(
    suggestedPaths,
    hasConcreteCandidates,
  );
  const didYouMean =
    hasConcreteCandidates
      ? `Did you mean: ${suggestedPaths.join(", ")}?`
      : null;

  return {
    ...(retryArgs ? {
      suggestedRetryCommand: renderPmCommand(retryArgs),
      suggestedRetryArgs: retryArgs,
    } : {}),
    unknownCommandExamples: retryArgs ? [renderPmCommand(retryArgs), ...examples.slice(1)] : examples,
    unknownCommandNextSteps: [
      ...(didYouMean ? [didYouMean] : []),
      'Run "pm --help --all" to list every command available in this runtime, including active extensions.',
      ...(didYouMean ? ["Use one of the suggested command paths above with --help to inspect valid flags and usage."] : []),
    ],
  };
}

function dedupeStrings(values: string[]): string[] {
  return Array.from(new Set(values));
}

function firstWhitespaceSeparatedToken(input: string): string {
  let token = "";
  for (const character of input) {
    if (
      character === " " ||
      character === "\t" ||
      character === "\n" ||
      character === "\r" ||
      character === "\f" ||
      character === "\v"
    ) {
      break;
    }
    token += character;
  }
  return token;
}

function trimTrailingPunctuationToken(token: string): string {
  let end = token.length;
  while (end > 0) {
    const character = token[end - 1];
    if (character !== "," && character !== ":" && character !== ";") {
      break;
    }
    end -= 1;
  }
  return token.slice(0, end);
}

/** Implements resolve child command by token for the public runtime surface of this module. */
export function resolveChildCommandByToken(
  parent: Command,
  token: string,
): Command | undefined {
  const normalizedToken = token.trim().toLowerCase();
  return parent.commands.find((candidate) => {
    if (candidate.name().trim().toLowerCase() === normalizedToken) {
      return true;
    }
    const aliases =
      typeof candidate.aliases === "function" ? candidate.aliases() : [];
    return aliases.some(
      (alias) => alias.trim().toLowerCase() === normalizedToken,
    );
  });
}

/** Implements check whether known help command path for the public runtime surface of this module. */
export function isKnownHelpCommandPath(
  root: Command,
  commandPathTokens: string[],
): boolean {
  if (commandPathTokens.length === 0) {
    return true;
  }
  let current = root;
  for (const [tokenIndex, token] of commandPathTokens.entries()) {
    const next = resolveChildCommandByToken(current, token);
    if (!next) {
      const declaredArguments = current.registeredArguments;
      return (
        declaredArguments.length > 0 &&
        (current.commands.length === 0 || declaredArguments[0]?.required === true) &&
        (declaredArguments.at(-1)?.variadic === true ||
          commandPathTokens.length - tokenIndex <= declaredArguments.length)
      );
    }
    current = next;
  }
  return true;
}

async function resolveWorkspaceUsageContext(
  bootstrapGlobal: ReturnType<typeof parseBootstrapGlobalOptions>,
  message: string,
  invocationArgv: string[],
  commandName: string | undefined,
): Promise<{
  allowedTypes: string;
  pmRoot?: string;
  settings?: Awaited<ReturnType<typeof readSettings>>;
  typeToFolder?: Record<string, string>;
  verifiedCollectionItemId?: string;
  runtimeFieldFlags: ReadonlyMap<string, readonly string[]>;
}> {
  try {
    const pmRoot = resolvePmRoot(process.cwd(), bootstrapGlobal.path);
    if (!(await pathExists(getSettingsPath(pmRoot)))) {
      return { allowedTypes: BUILTIN_TYPE_HELP_VALUES, runtimeFieldFlags: new Map() };
    }
    const settings = await readSettings(pmRoot);
    const extensionRegistrations = bootstrapGlobal.noExtensions
      ? undefined
      : getActiveExtensionRegistrations();
    const typeRegistry = resolveItemTypeRegistry(
      settings,
      extensionRegistrations,
    );
    let verifiedCollectionItemId: string | undefined;
    if (
      /too many arguments/i.test(message) &&
      ["comments", "docs", "files", "learnings", "notes", "test"].includes(
        commandName ?? "",
      )
    ) {
      const commandIndex = invocationArgv.findIndex(
        (token) => token === commandName,
      );
      const candidate = invocationArgv[commandIndex + 2];
      if (
        invocationArgv[commandIndex + 1]?.toLowerCase() === "add" &&
        candidate !== undefined &&
        !candidate.startsWith("-")
      ) {
        try {
          verifiedCollectionItemId = (
            await locateItem(
              pmRoot,
              candidate,
              settings.id_prefix,
              settings.item_format,
              typeRegistry.type_to_folder,
            )
          )?.id;
        } catch {
          // Usage rendering remains available when tracker storage is unreadable.
        }
      }
    }
    return {
      allowedTypes:
        typeRegistry.types.length > 0
          ? typeRegistry.types.join("|")
          : BUILTIN_TYPE_HELP_VALUES,
      pmRoot,
      settings,
      typeToFolder: typeRegistry.type_to_folder,
      verifiedCollectionItemId,
      runtimeFieldFlags: filterReachableRuntimeFieldPaths(
        collectRuntimeFieldFlagCommandPaths(resolveRuntimeFieldRegistry(settings.schema)),
        await resolveContributedCommandPaths(pmRoot, settings, bootstrapGlobal.noExtensions === true),
      ),
    };
  } catch {
    /* v8 ignore start -- defensive fallback for corrupted settings during usage-error rendering; command behavior is covered through normal settings paths */
    return { allowedTypes: BUILTIN_TYPE_HELP_VALUES, runtimeFieldFlags: new Map() };
    /* v8 ignore stop */
  }
}

function resolveUnknownOptionSuggestions(
  message: string,
  commandName: string | undefined,
  runtimeFieldFlags: ReadonlyMap<string, readonly string[]>,
): {
  match: RegExpMatchArray | null;
  suggestions: string[] | undefined;
  otherCommands: string[];
  scope: "declared_on_path" | "declared_elsewhere" | "declared_nowhere";
} {
  const match = message.match(/unknown option '([^']+)'/i);
  const suggestions =
    match && commandName
      ? dedupeStrings([
          ...getSemanticUnknownOptionSuggestions(commandName, match[1]),
          ...suggestNearestLongFlags(
            match[1],
            collectKnownLongFlags(commandName),
          ),
        ]).filter((candidate) => isCompatibleRecoveryFlag(match[1], candidate))
      : undefined;
  const otherCommands = match
    ? findOtherCommandsForFlag(match[1], commandName, runtimeFieldFlags)
    : [];
  const declaredOnPath =
    match !== null &&
    collectKnownLongFlags(commandName).includes(normalizeLongFlag(match[1]));
  return {
    match,
    suggestions,
    otherCommands,
    scope: declaredOnPath
      ? "declared_on_path"
      : otherCommands.length > 0
        ? "declared_elsewhere"
        : "declared_nowhere",
  };
}

function resolveSuggestedRetryForUnknownOption(
  invocationArgv: string[],
  unknownOptionMatch: RegExpMatchArray | null,
  unknownOptionSuggestions: string[] | undefined,
): string | undefined {
  if (
    !unknownOptionMatch ||
    !unknownOptionSuggestions ||
    unknownOptionSuggestions.length === 0
  ) {
    return undefined;
  }
  const rewritten = rewriteUnknownOptionArgv(
    invocationArgv,
    unknownOptionMatch[1],
    unknownOptionSuggestions[0],
  );
  return rewritten ? renderAttemptedCommand(rewritten) : undefined;
}

function resolveSuggestedRetryForMissingOption(
  message: string,
  invocationArgv: string[],
): string | undefined {
  const missingRequiredOption = message.match(
    /required option '([^']+)' not specified/i,
  );
  const requiredOptionToken = missingRequiredOption?.[1]
    ? trimTrailingPunctuationToken(
        firstWhitespaceSeparatedToken(missingRequiredOption[1].trim()),
      )
    : undefined;
  if (!requiredOptionToken?.startsWith("--")) {
    return undefined;
  }
  const commandName = parseBootstrapCommandName(invocationArgv);
  if (!commandName) {
    return undefined;
  }
  return renderMissingOptionRetry(invocationArgv, commandName, [
    requiredOptionToken,
  ]);
}

/** Recover split schema actions after namespace normalization while preserving the remaining arguments. */
function resolveSplitSchemaSubcommand(
  message: string,
  invocationArgv: string[],
): Partial<CommanderGuidanceContext> | undefined {
  if (!/too many arguments/i.test(message)) {
    return undefined;
  }
  const commandIndex = findBootstrapCommandTokenIndex(invocationArgv);
  const namespaced = findPmNamespacedCommand(invocationArgv.slice(commandIndex));
  if (namespaced?.alias !== "schema") {
    return undefined;
  }
  const schemaIndex = commandIndex! + namespaced.canonical_argv.length - 1;
  const verb = invocationArgv[schemaIndex + 1]?.trim().toLowerCase();
  const noun = invocationArgv[schemaIndex + 2]?.trim().toLowerCase();
  if (!verb || !noun) {
    return undefined;
  }
  const joined = `${verb}-${noun}`;
  if (
    !SCHEMA_SUBCOMMAND_VALUES.includes(
      joined as (typeof SCHEMA_SUBCOMMAND_VALUES)[number],
    )
  ) {
    return undefined;
  }
  const rewritten = [
    ...invocationArgv.slice(0, schemaIndex + 1),
    joined,
    ...invocationArgv.slice(schemaIndex + 3),
  ];
  return {
    unknownSubcommandPath: "schema",
    unknownSubcommandToken: `${verb} ${noun}`,
    unknownSubcommandAllowedValues: [...SCHEMA_SUBCOMMAND_VALUES],
    suggestedRetryCommand: renderAttemptedCommand(rewritten),
  };
}

/** Resolve recovery ownership only from declared command paths when a prefix option has unknown arity. */
function resolveRecoveryCommandName(
  message: string,
  invocationArgv: string[],
  rootProgram: Command,
  extensionDescriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
): string | undefined {
  const commandIndex = findBootstrapCommandTokenIndex(invocationArgv);
  const inferred = findPmNamespacedCommand(invocationArgv.slice(commandIndex))?.alias ?? parseBootstrapCommandName(invocationArgv);
  if (!/unknown option /i.test(message) || inferred === undefined) return inferred;
  const canonical = resolvePmCommandAlias(inferred)?.canonical ?? inferred;
  return PM_CORE_COMMAND_NAMES.some((name) => name === inferred) ||
    collectRuntimeCommandPaths(rootProgram, extensionDescriptors).includes(canonical)
    ? inferred
    : undefined;
}

/** Resolve runtime command ownership, workspace types and executable recovery guidance for a parser refusal. */
export async function resolveCommanderUsageContext(
  error: unknown,
  rootProgram: Command,
  extensionDescriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
  guidanceOverrides: Partial<CommanderGuidanceContext> = {},
  invocationArgs: readonly string[] = process.argv.slice(2),
): Promise<CommanderUsageContext> {
  const rawMessage =
    typeof error === "object" && error !== null
      ? (error as { message?: string }).message
      : undefined;
  // Guidance is derived only from credential-free tokens (pm-nhauur); options such
  // as the tracker path are still read from the caller's tokens. Commander's own
  // message is classified as written (fragment redaction could rewrite words such
  // as "option"), and every rendering of it passes the guidance choke point.
  const message = rawMessage ?? "Invalid command usage";
  const normalizedArgv = normalizeBootstrapInvocation([...invocationArgs]).argv;
  const invocationArgv = redactRefusalArgv(normalizedArgv);
  const bootstrapGlobal = parseBootstrapGlobalOptions(normalizedArgv);
  const commandName = resolveRecoveryCommandName(message, invocationArgv, rootProgram, extensionDescriptors);
  const attemptedCommand = renderAttemptedCommand(invocationArgv);
  const providedOptionFlags = extractProvidedOptionFlags(invocationArgv);
  const workspaceUsage = await resolveWorkspaceUsageContext(
    bootstrapGlobal,
    message,
    invocationArgv,
    commandName,
  );
  const allowedTypes = workspaceUsage.allowedTypes;
  const unknownCommandGuidance = buildUnknownCommandGuidanceFromRuntime(
    message,
    rootProgram,
    extensionDescriptors,
    invocationArgv,
  );
  const unknownOption = resolveUnknownOptionSuggestions(
    message,
    commandName,
    workspaceUsage.runtimeFieldFlags,
  );
  const splitSchemaSubcommand = resolveSplitSchemaSubcommand(
    message,
    invocationArgv,
  );
  const suggestedRetryCommand =
    splitSchemaSubcommand?.suggestedRetryCommand ??
    resolveSuggestedRetryForUnknownOption(
      invocationArgv,
      unknownOption.match,
      unknownOption.suggestions,
    ) ??
    resolveSuggestedRetryForMissingOption(message, invocationArgv);
  return {
    message,
    commandName,
    allowedTypes,
    attemptedCommand,
    normalizedInvocationArgs: [...invocationArgv],
    providedOptionFlags,
    unknownOptionSuggestions: unknownOption.suggestions,
    unknownOptionOtherCommands:
      unknownOption.otherCommands.length > 0
        ? unknownOption.otherCommands.slice(0, 12)
        : undefined,
    unknownOptionOtherCommandsTotal:
      unknownOption.otherCommands.length > 0
        ? unknownOption.otherCommands.length
        : undefined,
    unknownOptionOtherCommandsTruncated:
      unknownOption.otherCommands.length > 12 || undefined,
    unknownOptionScope: unknownOption.scope,
    suggestedRetryCommand,
    verifiedCollectionItemId: workspaceUsage.verifiedCollectionItemId,
    linkedResourceValueList: await resolveLinkedResourceValueList(message, commandName, rootProgram, invocationArgv),
    ...splitSchemaSubcommand,
    ...unknownCommandGuidance,
    ...guidanceOverrides,
  };
}

/** The value-list recovery of a linked-resource command whose operands overflowed (pm-gh1791), loaded only for that refusal. */
async function resolveLinkedResourceValueList(
  message: string,
  commandName: string | undefined,
  rootProgram: Command,
  invocationArgv: readonly string[],
): Promise<LinkedResourceValueListRecovery | undefined> {
  if (!/too many arguments/i.test(message)) return undefined;
  const { resolveUsageValueListRecovery } = await import("./linked-resource-value-list.js");
  return resolveUsageValueListRecovery(commandName, rootProgram, invocationArgv);
}

/** Implements format commander usage message for the public runtime surface of this module. */
export async function formatCommanderUsageMessage(
  error: unknown,
  rootProgram: Command,
  extensionDescriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
  guidanceOverrides: Partial<CommanderGuidanceContext> = {},
  invocationArgs: readonly string[] = process.argv.slice(2),
): Promise<string> {
  const usageContext = await resolveCommanderUsageContext(
    error,
    rootProgram,
    extensionDescriptors,
    guidanceOverrides,
    invocationArgs,
  );
  const { message, commandName, allowedTypes, ...guidance } = usageContext;
  // Usage refusals honour --lean like every other text refusal (GH-1610).
  const lean = parseBootstrapGlobalOptions(usageContext.normalizedInvocationArgs).lean;
  const formatted = formatCommanderErrorForDisplay(message, commandName, allowedTypes, guidance, { lean });
  const serviceOverride = await runActiveServiceOverride("help_format", {
    message: formatted,
    command: commandName,
    allowed_types: allowedTypes,
  });
  if (serviceOverride.handled && typeof serviceOverride.result === "string") {
    return serviceOverride.result;
  }
  return formatted;
}

/** Implements format commander usage json for the public runtime surface of this module. */
export async function formatCommanderUsageJson(
  error: unknown,
  rootProgram: Command,
  extensionDescriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
  lean = false,
  guidanceOverrides: Partial<CommanderGuidanceContext> = {},
  invocationArgs: readonly string[] = process.argv.slice(2),
): Promise<string> {
  const usageContext = await resolveCommanderUsageContext(
    error,
    rootProgram,
    extensionDescriptors,
    guidanceOverrides,
    invocationArgs,
  );
  const envelope = formatCommanderErrorForJson(
    usageContext.message,
    usageContext.commandName,
    usageContext.allowedTypes,
    EXIT_CODE.USAGE,
    usageContext,
  );
  const projected = lean ? projectLeanErrorEnvelope(envelope) : envelope;
  const accountingRequested = parseBootstrapGlobalOptions(
    usageContext.normalizedInvocationArgs,
  ).tokenAccounting === true;
  return JSON.stringify(
    accountingRequested ? attachOutputTokenAccounting(projected, (value) => `${JSON.stringify(value, null, 2)}\n`) : projected,
    null,
    2,
  );
}

/** Public contract for test only, shared by SDK and presentation-layer consumers. */
export const _testOnly = {
  collectKnownLongFlags,
  collectInstalledPackageCommandPathHints,
  resolveOptionalPackageInstallHint,
  resolveSuggestedRetryForMissingOption,
  suggestNearestLongFlags,
};
