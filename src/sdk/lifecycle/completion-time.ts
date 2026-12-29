/**
 * @module sdk/lifecycle/completion-time
 *
 * One rule for the completion time of an item, shared by create and update and
 * so by every bulk path (GH-1931): a status that says the work was done has
 * one, any other status has none.
 */
import { isDoneStatus } from "../../core/item/status.js";
import type { RuntimeFieldDefinitionResolved, RuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolveIsoOrRelative } from "../../core/shared/time.js";
import type { ItemMetadata, ItemStatus } from "../../types/index.js";

/** Read a completion time given for an item, or refuse it and name the statuses that take one. `flag` is the option that gave it. */
export function readCompletionTime(given: string, status: ItemStatus, registry: RuntimeStatusRegistry, now: string, flag = "--completed-at"): string {
  if (!isDoneStatus(status, registry)) {
    const done = [...new Set([registry.close_status, ...registry.terminal_done_statuses])].join(", ");
    throw new PmCliError(
      `${flag} needs a status that means the work was done (${done}); the status of this item is ${status}.`,
      EXIT_CODE.USAGE,
      {
        code: "invalid_argument_value",
        field: "completed_at",
        required: `The status has to be one of: ${done}.`,
        nextSteps: [`Leave out ${flag}, or move the item to one of these statuses in the same command.`],
      },
    );
  }
  return resolveIsoOrRelative(given, new Date(now), flag.replace(/^--/u, ""));
}

/**
 * The value a schema field stores under its metadata key. A field that stores
 * `completed_at` follows the rule of `--completed-at` for the status the write
 * leaves, so it never dates work that is not done (pm-somai8).
 */
export function schemaFieldValue(key: string, value: unknown, fields: readonly RuntimeFieldDefinitionResolved[], status: ItemStatus, registry: RuntimeStatusRegistry, now: string): unknown {
  if (key !== "completed_at" || typeof value !== "string") return value;
  return readCompletionTime(value, status, registry, now, `--${fields.find((field) => field.metadata_key === key)!.cli_flag}`);
}

/** The completion time a new item stores: the given one, else the time of the create for a done status. */
export function completionTimeOfCreate(given: string | undefined, status: ItemStatus, registry: RuntimeStatusRegistry, now: string): string | undefined {
  if (given !== undefined) return readCompletionTime(given, status, registry, now);
  return isDoneStatus(status, registry) ? now : undefined;
}

/**
 * Keep the completion time in step with a move between statuses. Work that gets
 * done has the time of the move, also when an earlier release stored a time
 * while the item was open or canceled, and work that turns out not to be done
 * loses its time, as does a time of an earlier release when an item moves between
 * statuses that are not done. A repeated status, or a move from done to done,
 * changes nothing. Only a closed item without any time gets the one that its
 * closing time gets. Returns whether the stored time changed.
 */
export function settleCompletionTime(metadata: ItemMetadata, previousStatus: ItemStatus, registry: RuntimeStatusRegistry, now: string): boolean {
  const held = metadata.completed_at ?? undefined;
  const done = isDoneStatus(metadata.status, registry);
  const wasDone = isDoneStatus(previousStatus, registry);
  const isUndatedClosure = done && held === undefined && metadata.closed_at === now;
  const keeps = done ? wasDone && !isUndatedClosure : metadata.status === previousStatus;
  if (keeps) return false;
  if (done) metadata.completed_at = now;
  else delete metadata.completed_at;
  return metadata.completed_at !== held;
}
