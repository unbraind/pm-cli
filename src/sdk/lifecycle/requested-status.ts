/**
 * @module sdk/lifecycle/requested-status
 *
 * Settles the one status a create or update asks for (pm-tjj008). A schema
 * field may store its values under `status`, so a request can name a status
 * through the core option, through that field, or through both. Every
 * lifecycle effect (close routing, claim release, reopen evidence, workflow
 * transitions, the unclaimed preflight) must judge the status the write
 * persists, so the two inputs are settled into one before anything reads them.
 */
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { normalizeStatusInput } from "../../core/item/status.js";
import { transferMutationStdinTokenPolicy } from "../../core/item/parse.js";
import { collectRuntimeUpdateFieldValues, readRuntimeFieldOptionValue, resolveCandidateOptionKeys } from "../../core/schema/runtime-field-values.js";
import { runtimeFieldOptionTarget, type RuntimeFieldDefinitionResolved, type RuntimeFieldRegistry, type RuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import { declaredMutationOptionKeys } from "../cli-contracts/mutation-option-keys.js";

/**
 * The status the request persists: the value a schema field storing `status`
 * supplies, resolved to the status the write stores, or the core option. Two different statuses in one request have no
 * order that is right for both, so they are refused before any write.
 */
export function settleRequestedStatus(
  coreStatus: string | undefined,
  fieldValues: Readonly<Record<string, unknown>>,
  registry: RuntimeStatusRegistry,
): string | undefined {
  if (!Object.hasOwn(fieldValues, "status")) return coreStatus;
  const supplied = String(fieldValues.status ?? "").trim();
  const field = normalizeStatusInput(supplied, registry);
  if (field === undefined) {
    // An empty or unknown value would leave an item no read accepts.
    const allowed = registry.definitions.map((definition) => definition.id);
    throw new PmCliError(`Invalid status value "${supplied}" for a schema field that stores status. Allowed: ${allowed.join(", ")}`, EXIT_CODE.USAGE, { code: "invalid_argument_value", field: "status", value: supplied, allowed });
  }
  if (coreStatus === undefined) return field;
  const core = normalizeStatusInput(coreStatus, registry) ?? coreStatus.trim();
  if (core === field) return coreStatus;
  const required = "Name one status: pass the status option, or the schema field that stores status, or the same status in both.";
  throw new PmCliError(
    `The status option names "${core}", but a schema field that stores status names "${field}". No changes were made.`,
    EXIT_CODE.USAGE,
    {
      code: "schema_field_status_conflict",
      field: "status",
      required,
      why: "Claims, close governance and workflow transitions follow the status the item stores, and one item stores one status.",
      nextSteps: [required],
    },
  );
}

/** Options create reads for itself. */
const PM_CREATE_OPTIONS: ReadonlySet<string> = new Set(declaredMutationOptionKeys("create"));

/**
 * Settle the status a create's caller asked for, then let it stand above the selected template: a template value for the
 * same stored status takes the caller's. Inputs the item type consumed as its own options are no longer in `resolved`,
 * so they name no status.
 */
export function settleCallerCreateStatus(
  caller: Readonly<Record<string, unknown>>,
  resolved: Record<string, unknown>,
  fields: readonly RuntimeFieldDefinitionResolved[],
  registry: RuntimeStatusRegistry,
): void {
  const statusFields = fields.filter((definition) => definition.metadata_key === "status" && definition.commands.includes("create"));
  if (statusFields.length === 0) return;
  const stated = Object.fromEntries(Object.entries(caller).filter(([key, value]) => value !== undefined && resolved[key] !== undefined));
  let status = stated.status as string | undefined;
  for (const definition of statusFields) {
    const value = readRuntimeFieldOptionValue(stated, definition);
    if (value !== undefined) status = settleRequestedStatus(status, { status: value }, registry);
  }
  if (status === undefined) {
    // The template alone names the status, which is judged like any other.
    for (const definition of statusFields) {
      const value = readRuntimeFieldOptionValue(resolved, definition);
      if (value !== undefined) settleRequestedStatus(undefined, { status: value }, registry);
    }
    return;
  }
  for (const definition of statusFields) {
    const read = resolveCandidateOptionKeys(definition).find((key) => resolved[key] !== undefined);
    if (read === undefined || stated[read] !== undefined) continue;
    // Never through an option of pm's own, such as id: the template's value there also means something else.
    const carrier = [read, runtimeFieldOptionTarget(definition)].find((key) => !PM_CREATE_OPTIONS.has(key));
    if (carrier !== undefined) resolved[carrier] = status;
  }
}

/**
 * Read the schema field values of an update and settle the status they and the core option ask for. A field storing
 * status becomes the status option, so everything the update judges by that option judges the status it persists.
 * `statusSettled` marks the field update before a routed close, which stores no status: the closure writer does.
 */
export function settleUpdateStatus<Options extends { status?: string; runtimeFieldCommands?: Parameters<typeof collectRuntimeUpdateFieldValues>[2] }>(
  supplied: Options,
  runtimeFieldRegistry: RuntimeFieldRegistry,
  statusRegistry: RuntimeStatusRegistry,
  statusSettled: boolean,
): { options: Options; runtimeFieldUpdates: Record<string, unknown> } {
  const collected = collectRuntimeUpdateFieldValues(supplied as Record<string, unknown>, runtimeFieldRegistry, supplied.runtimeFieldCommands);
  if (!Object.hasOwn(collected, "status")) return { options: supplied, runtimeFieldUpdates: collected };
  const { status: _status, ...runtimeFieldUpdates } = collected;
  if (statusSettled) return { options: supplied, runtimeFieldUpdates };
  const status = settleRequestedStatus(supplied.status, collected, statusRegistry);
  return { options: transferMutationStdinTokenPolicy(supplied, { ...supplied, status }), runtimeFieldUpdates };
}
