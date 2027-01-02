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
  isMutationAction,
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
import { resolveCommandWriteTargets } from "../sdk/cli-contracts/command-write-contracts.js";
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
const POSITIONAL_MUTATION_VERBS = new Set([
  "activate",
  "add",
  "add-field",
  "add-status",
  "add-type",
  "apply",
  "compact",
  "create",
  "deactivate",
  "delete",
  "disable",
  "edit",
  "enable",
  "import",
  "infer",
  "install",
  "materialize",
  "migrate",
  "redact",
  "remove",
  "remove-field",
  "remove-status",
  "remove-type",
  "remap-status",
  "rename-field",
  "rename-type",
  "repair",
  "run",
  "save",
  "set",
  "unset",
  "update",
  "upgrade",
]);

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

/** Commands that add a text or a link, where the decision above looks for `--add` only. Each of them takes `--force`. */
const ARTIFACT_COMMANDS = new Set(["comments", "notes", "learnings", "files", "files discover", "docs"]);

/** The decision for the gates that refuse a write: these commands also write a text given as an operand, and by other options. */
function decideRefusableWrite(commandPath: string, operands: string[], options: Record<string, unknown>): WriteGateDecision {
  if (!ARTIFACT_COMMANDS.has(commandPath)) return decideWriteGate(commandPath, options);
  // The parser has chosen the action of files and docs, so an id that is called like one of their subcommands is an id.
  const isMutation = writesByContract(commandPath, TEXT_APPEND_COMMANDS.has(commandPath) ? operands : [], options);
  return { isMutation, forceCapable: true, forceRequested: options.force === true };
}

function isMutationInvocation(
  commandPath: string,
  commandArgs: string[],
  options: Record<string, unknown>,
): boolean {
  if (decideRefusableWrite(commandPath, commandArgs, options).isMutation) {
    return true;
  }
  const normalizedCommand = commandPath.trim().toLowerCase();
  // That decision is complete for these: what is left are ids and text, which can read like a verb.
  if (ARTIFACT_COMMANDS.has(normalizedCommand)) {
    return false;
  }
  if (!isMutationAction(normalizedCommand)) {
    return false;
  }
  if (
    [
      "close-many",
      "close-task",
      "copy",
      "delete",
      "discover",
      "focus",
      "pause-task",
      "start-task",
      "update-many",
    ].includes(normalizedCommand)
  ) {
    return true;
  }
  return commandArgs.some((argument) =>
    POSITIONAL_MUTATION_VERBS.has(argument.trim().toLowerCase()),
  );
}

/** Whether a schema call writes, by the contract of its subcommand. Its operands are names, and a field or a policy can be named like a verb. */
async function writesSchema(operands: string[], options: Record<string, unknown>): Promise<boolean> {
  const { SCHEMA_SUBCOMMANDS } = await import("../sdk/schema.js");
  const { action } = resolveSchemaAction(operands[0], operands[1], SCHEMA_SUBCOMMANDS);
  // The command itself says what is wrong with a word it does not know.
  if (action.length > 0 && !SCHEMA_SUBCOMMANDS.some((known) => known === action)) return false;
  return writesByContract("schema", [action], options);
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
  global: { author?: string; force?: boolean; json?: boolean },
  pmRoot: string,
): Promise<void> {
  enforceSchemaMigrationInput(commandPath, commandArgs, options);
  const isMutation = commandPath.trim().toLowerCase() === "schema" ? await writesSchema(commandArgs, options) : isMutationInvocation(commandPath, commandArgs, options);
  if (!isMutation) {
    return;
  }
  if (!(await pathExists(getSettingsPath(pmRoot)))) {
    return;
  }
  const settings = await readSettingsWithMetadata(pmRoot);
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
    author: resolveAuthor(global.author, settings.settings.author_default),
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
  if (!writeGate.isMutation) {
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
