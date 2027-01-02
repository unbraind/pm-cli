/**
 * @module cli/migration-gates
 *
 * Provides CLI runtime support for Migration Gates.
 */
import {
  pathExists,
  getActiveExtensionRegistrations,
  type PreflightRuntimeDecision,
  resolveItemTypeRegistry,
  migrateItemFilesToFormat,
  getSettingsPath,
  isSettingsReadFallback,
  persistSelectedItemFormat,
  readSettingsWithMetadata,
  writeSettings,
  EXIT_CODE,
  PmCliError,
  toNonEmptyStringOrUndefined,
  printError,
  evaluateMutationGuard,
  resolveAuthor,
  locateItem,
  readLocatedItem,
  normalizeStatusInput,
  resolveRuntimeStatusRegistry,
  resolveRuntimeFieldRegistry,
  collectRuntimeUpdateFieldValues,
  isLegacyNoneToken,
  settleRequestedStatus,
} from "../sdk/runtime-primitives.js";
import { readHandlerOptions } from "../sdk/cli-contracts/command-invocation.js";
import { resolveCommandWriteTargets, resolveRecordChange } from "../sdk/cli-contracts/command-write-contracts.js";
import { resolveSchemaAction } from "./schema-registration-helpers.js";
import { emitPreflightWarning, resolvePreflightJsonMode } from "./preflight-warnings.js";
import { isInProgressWorkStatus } from "../sdk/start-task-status.js";
/** Documents the mandatory migration blocker payload exchanged by command, SDK, and package integrations. */
export interface MandatoryMigrationBlocker {
  /** Value that configures or reports layer for this contract. */
  layer: "global" | "project";
  /** Value that configures or reports name for this contract. */
  name: string;
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Lifecycle state reported for status. */
  status: string;
}

/** Documents the write gate decision payload exchanged by command, SDK, and package integrations. */
export interface WriteGateDecision {
  /** Whether mutation applies to this operation. */
  isMutation: boolean;
  /** Value that configures or reports force capable for this contract. */
  forceCapable: boolean;
  /** Value that configures or reports force requested for this contract. */
  forceRequested: boolean;
}

/** Implements resolve migration id for the public runtime surface of this module. */
export function resolveMigrationId(
  definition: Record<string, unknown>,
  fallbackIndex: number,
): string {
  const explicit = toNonEmptyStringOrUndefined(definition.id);
  if (explicit) {
    return explicit;
  }
  return `migration-${String(fallbackIndex + 1).padStart(3, "0")}`;
}

/** Implements resolve normalized migration status for the public runtime surface of this module. */
export function resolveNormalizedMigrationStatus(
  definition: Record<string, unknown>,
): string {
  const normalized = toNonEmptyStringOrUndefined(
    definition.status,
  )?.toLowerCase();
  return normalized ?? "pending";
}

function isMandatoryMigrationDefinition(
  definition: Record<string, unknown>,
): boolean {
  return definition.mandatory === true;
}

function compareMandatoryMigrationBlockers(
  left: MandatoryMigrationBlocker,
  right: MandatoryMigrationBlocker,
): number {
  const byLayer = left.layer.localeCompare(right.layer);
  if (byLayer !== 0) {
    return byLayer;
  }
  const byName = left.name.localeCompare(right.name);
  if (byName !== 0) {
    return byName;
  }
  return left.id.localeCompare(right.id);
}

/** Implements collect mandatory migration blockers for the public runtime surface of this module. */
export function collectMandatoryMigrationBlockers(
  migrations: Array<{
    layer: "global" | "project";
    name: string;
    definition: Record<string, unknown>;
  }>,
): MandatoryMigrationBlocker[] {
  const blockers: MandatoryMigrationBlocker[] = [];
  migrations.forEach((entry, index) => {
    if (!isMandatoryMigrationDefinition(entry.definition)) {
      return;
    }
    const status = resolveNormalizedMigrationStatus(entry.definition);
    if (status === "applied") {
      return;
    }
    blockers.push({
      layer: entry.layer,
      name: entry.name,
      id: resolveMigrationId(entry.definition, index),
      status,
    });
  });
  blockers.sort(compareMandatoryMigrationBlockers);
  return blockers;
}

function hasMutatingListValues(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

const ALWAYS_MUTATING_COMMANDS = new Set([
  "create",
  "beads import",
  "todos import",
]);
const FORCEABLE_MUTATING_COMMANDS = new Set([
  "restore",
  "update",
  "close",
  "delete",
  "append",
  "claim",
  "release",
]);
const TEXT_APPEND_COMMANDS = new Set(["comments", "notes", "learnings"]);
const LIST_MUTATION_COMMANDS = new Set(["files", "docs", "test"]);

/** Implements decide write gate for the public runtime surface of this module. */
export function decideWriteGate(
  commandPath: string,
  options: Record<string, unknown>,
): WriteGateDecision {
  const forceRequested = options.force === true;
  if (ALWAYS_MUTATING_COMMANDS.has(commandPath)) {
    return { isMutation: true, forceCapable: false, forceRequested: false };
  }
  if (FORCEABLE_MUTATING_COMMANDS.has(commandPath)) {
    return { isMutation: true, forceCapable: true, forceRequested };
  }
  if (TEXT_APPEND_COMMANDS.has(commandPath)) {
    return {
      isMutation: typeof options.add === "string",
      forceCapable: true,
      forceRequested,
    };
  }
  if (LIST_MUTATION_COMMANDS.has(commandPath)) {
    return {
      isMutation:
        hasMutatingListValues(options.add) ||
        hasMutatingListValues(options.remove),
      forceCapable: true,
      forceRequested,
    };
  }
  return { isMutation: false, forceCapable: false, forceRequested: false };
}

/** Whether a call changes something, by the write contract of its command, which knows every option with its aliases. */
function writesByContract(operation: string, operands: string[], options: Record<string, unknown>): boolean {
  return resolveCommandWriteTargets({ operation, operands, options: readHandlerOptions(operation, options) })!.length > 0;
}

/** Commands that add a text or a link. Their write contract decides for the gates, and each of them takes `--force`. */
const ARTIFACT_COMMANDS = new Set(["comments", "notes", "learnings", "files", "files discover", "docs"]);

/** The decision for the gates that refuse a write: these commands also write a text given as an operand, and by other options. */
function decideRefusableWrite(commandPath: string, operands: string[], options: Record<string, unknown>): WriteGateDecision {
  if (!ARTIFACT_COMMANDS.has(commandPath)) return decideWriteGate(commandPath, options);
  // The parser has chosen the action of files and docs, so an id that is called like one of their subcommands is an id.
  const isMutation = writesByContract(commandPath, TEXT_APPEND_COMMANDS.has(commandPath) ? operands : [], options);
  return { isMutation, forceCapable: true, forceRequested: options.force === true };
}

/** What a call changes that its tracker may ask an author for. */
interface AuthoredChange {
  /** The tracker, which a call of `init` can name itself. */
  pmRoot: string;
  /** What changes there. Results of tests count only where the tracker records them. */
  change: "records" | "test-results";
}

/**
 * The options that make a repeated `init` change the settings or the schema of a tracker that exists. Without one of
 * them a call can be repeated as it is.
 */
function changesExistingTracker(options: Record<string, unknown>): boolean {
  const guidance = toNonEmptyStringOrUndefined(options.agentGuidance)?.toLowerCase();
  return options.force === true || options.withPackages === true || options.typePreset !== undefined || guidance === "add" || guidance === "skip";
}

/**
 * Find what a call changes, by the write contract of its command; undefined for a read, a preview, an action the
 * command does not know and the files pm rebuilds. Nothing is known about a command of an extension.
 */
async function findAuthoredChange(operation: string, operands: string[], options: Record<string, unknown>, selected: { path?: string; pmRoot: string }): Promise<AuthoredChange | undefined> {
  if (operation === "init") {
    if (!changesExistingTracker(options)) return undefined;
    const { resolveInitInvocation } = await import("../sdk/environment/init-target.js");
    return { pmRoot: resolveInitInvocation(process.cwd(), { path: selected.path }, operands[0], toNonEmptyStringOrUndefined(options.workspace)).pmRoot, change: "records" };
  }
  const change = await readRecordChange(operation, operands, options);
  return change && { pmRoot: selected.pmRoot, change };
}

/** What a call changes, with its operands read as the command reads them. */
async function readRecordChange(operation: string, operands: string[], options: Record<string, unknown>): Promise<AuthoredChange["change"] | undefined> {
  if (ARTIFACT_COMMANDS.has(operation)) return decideRefusableWrite(operation, operands, options).isMutation ? "records" : undefined;
  const words = operation === "schema" ? await readSchemaAction(operands) : operands;
  return words && resolveRecordChange({ operation, operands: words, options: readHandlerOptions(operation, options) });
}

/** The action of a schema call; undefined for a word it does not know, which the command itself corrects. Its operands are names, and a field or a policy can be named like a verb. */
async function readSchemaAction(operands: string[]): Promise<string[] | undefined> {
  const { SCHEMA_SUBCOMMANDS } = await import("../sdk/schema.js");
  const { action } = resolveSchemaAction(operands[0], operands[1], SCHEMA_SUBCOMMANDS);
  return action.length > 0 && !SCHEMA_SUBCOMMANDS.some((known) => known === action) ? undefined : [action];
}

/**
 * The author a call names. A disposition of unknown authors is recorded with its reviewer. An observation of `stats`
 * names its author inside the document, and is recorded with exactly that one.
 */
function readNamedAuthor(operation: string, options: Record<string, unknown>, author: string | undefined): string | undefined {
  if (operation === "history-author-acknowledge") return toNonEmptyStringOrUndefined(options.reviewer) ?? author;
  if (operation !== "stats" || typeof options.analytics !== "string") return author;
  try {
    const { author: observer } = JSON.parse(options.analytics) as { author?: unknown };
    return typeof observer === "string" ? observer : author;
  } catch {
    return author;
  }
}

/** Convert incomplete schema-evolution CLI invocations into typed usage errors. */
export function enforceSchemaMigrationInput(
  commandPath: string,
  commandArgs: string[],
  options: Record<string, unknown>,
): void {
  const subcommand = commandArgs[0]?.trim().toLowerCase() ?? "";
  if (
    commandPath.trim().toLowerCase() !== "schema" ||
    !["rename-type", "rename-field", "remap-status"].includes(subcommand)
  ) {
    return;
  }
  const missing: string[] = [];
  if (!toNonEmptyStringOrUndefined(commandArgs[1])) missing.push("source");
  if (!toNonEmptyStringOrUndefined(options.to)) missing.push("--to");
  if (missing.length === 0) {
    return;
  }
  throw new PmCliError(
    `Schema migration requires ${missing.join(", ")}.`,
    EXIT_CODE.USAGE,
    {
      code: "schema_migration_input_required",
      required: missing.join(","),
      why: "Schema migrations require a source and target. A workspace-bound stable migration id is derived automatically when --migration-id is omitted.",
      recovery: {
        recovery_mode: "compact",
        missing_required_fields: missing,
        suggested_flags: missing.filter((entry) => entry.startsWith("--")),
        suggested_retry: `pm schema ${subcommand} <source> --to <target>`,
      },
    },
  );
}

/**
 * The assignee an update leaves. A schema field storing it is written last and literally, so its value stands even when
 * it spells a word that clears the assignee option.
 */
function assigneeAfterUpdate(option: unknown, fieldValue: unknown, current: string | undefined): string | undefined {
  if (fieldValue !== undefined) return String(fieldValue).trim();
  if (typeof option !== "string") return current?.trim();
  const requested = option.trim();
  return requested === "" || isLegacyNoneToken(requested) ? undefined : requested;
}

async function warnForUnclaimedInProgressUpdate(
  commandPath: string,
  commandArgs: string[],
  options: Record<string, unknown>,
  pmRoot: string,
  settings: Awaited<ReturnType<typeof readSettingsWithMetadata>>["settings"],
): Promise<void> {
  if (commandPath.trim().toLowerCase() !== "update") {
    return;
  }
  // The request resolves exactly as update resolves it, and is judged by the in-progress classification `next` reads
  // (isInProgressWorkStatus), so any spelling of the status names the same status (pm-bivcrl): the status a start writes,
  // or the in-progress role the workflow names. A role that only falls back to the open status is not in-progress work.
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  // A schema field may store the status, so the judged status is the one update settles from both inputs (pm-tjj008).
  // Fields read what update leaves them: an option that spells a clear, such as "none", is one before any field reads it.
  const [{ normalizeLegacyNoneUpdateOptions }, { normalizeUpdateOptions }] = await Promise.all([import("../sdk/lifecycle/update.js"), import("../sdk/cli-contracts/registration-helpers.js")]);
  const fieldValues = collectRuntimeUpdateFieldValues(normalizeLegacyNoneUpdateOptions(normalizeUpdateOptions(options)) as Record<string, unknown>, resolveRuntimeFieldRegistry(settings.schema));
  const status = settleRequestedStatus(typeof options.status === "string" ? options.status : undefined, fieldValues, statusRegistry);
  if (status === undefined || !isInProgressWorkStatus(statusRegistry, normalizeStatusInput(status, statusRegistry))) {
    return;
  }
  const rawId = commandArgs[0];
  if (!rawId) {
    return;
  }
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const located = await locateItem(
    pmRoot,
    rawId,
    settings.id_prefix,
    settings.item_format,
    typeRegistry.type_to_folder,
  );
  if (!located) {
    return;
  }
  const current = await readLocatedItem(located, { schema: settings.schema });
  const prospectiveAssignee = assigneeAfterUpdate(options.assignee, fieldValues.assignee, current.document.metadata.assignee);
  if (prospectiveAssignee) {
    return;
  }
  printError(
    `warning:in_progress_item_unclaimed:${located.id}:claim_with=pm claim ${located.id}`,
  );
}

/**
 * Apply SDK-owned provenance and secret policy to one parsed CLI invocation.
 * Advisories use invocation diagnostics so JSON failures remain parseable.
 */
export async function enforceMutationGuardPreflight(
  commandPath: string,
  commandArgs: string[],
  options: Record<string, unknown>,
  global: { author?: string; force?: boolean; json?: boolean; path?: string },
  selectedRoot: string,
): Promise<void> {
  enforceSchemaMigrationInput(commandPath, commandArgs, options);
  const operation = commandPath.trim().toLowerCase();
  const authored = await findAuthoredChange(operation, commandArgs, options, { path: global.path, pmRoot: selectedRoot });
  if (authored === undefined) {
    return;
  }
  const { change, pmRoot } = authored;
  if (!(await pathExists(getSettingsPath(pmRoot)))) {
    return;
  }
  const settings = await readSettingsWithMetadata(pmRoot);
  if (change === "test-results" && !settings.settings.testing.record_results_to_items) {
    return;
  }
  if (!resolvePreflightJsonMode(global.json === true)) {
    // An advisory refuses nothing: update refuses what cannot be read or settled, once it has read every input.
    await warnForUnclaimedInProgressUpdate(
      commandPath,
      commandArgs,
      options,
      pmRoot,
      settings.settings,
    ).catch(() => undefined);
  }
  const result = evaluateMutationGuard({
    author: resolveAuthor(readNamedAuthor(operation, options, global.author), settings.settings.author_default),
    payload: { command: commandPath, args: commandArgs, options },
    settings: settings.settings.mutation_guard,
    force: global.force === true || options.force === true,
  });
  for (const warning of result.warnings) {
    emitPreflightWarning(warning);
  }
}

/** Implements enforce mandatory migration write gate for the public runtime surface of this module. */
export function enforceMandatoryMigrationWriteGate(
  commandPath: string,
  options: Record<string, unknown>,
  blockers: MandatoryMigrationBlocker[],
  operands: string[] = [],
): void {
  if (blockers.length === 0) {
    return;
  }
  const decision = decideRefusableWrite(commandPath, operands, options);
  if (!decision.isMutation) {
    return;
  }
  if (decision.forceCapable && decision.forceRequested) {
    return;
  }
  const codes = blockers.map(
    (entry) =>
      `extension_migration_blocking:${entry.layer}:${entry.name}:${entry.id}:${entry.status}`,
  );
  const forceGuidance = decision.forceCapable
    ? "Re-run this command with --force to bypass."
    : "This command path does not support --force bypass.";
  throw new PmCliError(
    `Write command "${commandPath}" blocked by unresolved mandatory extension migrations (${codes.join(",")}). ${forceGuidance}`,
    EXIT_CODE.CONFLICT,
  );
}

/** Implements enforce item format write gate and preflight migration for the public runtime surface of this module. */
export async function enforceItemFormatWriteGateAndPreflightMigration(
  commandPath: string,
  options: Record<string, unknown>,
  pmRoot: string,
  decision: PreflightRuntimeDecision,
): Promise<void> {
  const writeGate = decideWriteGate(commandPath, options);
  // A preview changes nothing, so it does not settle the format of the tracker either.
  if (!writeGate.isMutation || (options.dryRun === true && !writesByContract(commandPath, [], options))) {
    return;
  }
  if (
    !decision.enforce_item_format_gate &&
    !decision.run_preflight_item_format_sync
  ) {
    return;
  }
  if (!(await pathExists(getSettingsPath(pmRoot)))) {
    return;
  }
  const { settings, metadata, warnings } =
    await readSettingsWithMetadata(pmRoot);
  for (const warning of warnings) {
    emitPreflightWarning(warning);
  }
  // An unreadable stored document is never acted on automatically: neither
  // the item_format pin nor the pre-mutation format migration runs on the
  // defaults fallback, whose format and schema can differ from the stored
  // ones. The command runs on the fallback and the warning stands.
  if (isSettingsReadFallback(settings)) {
    return;
  }
  if (
    decision.enforce_item_format_gate &&
    !metadata.has_explicit_item_format
  ) {
    persistSelectedItemFormat(settings);
    await writeSettings(pmRoot, settings, "item_format:auto_select_default");
  }
  if (decision.run_preflight_item_format_sync) {
    const typeRegistry = resolveItemTypeRegistry(
      settings,
      getActiveExtensionRegistrations(),
    );
    await migrateItemFilesToFormat(
      pmRoot,
      settings.item_format,
      "item_format:pre_mutation_sync",
      typeRegistry.type_to_folder,
      settings.schema,
    );
  }
}
