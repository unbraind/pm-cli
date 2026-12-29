/**
 * @module sdk/lifecycle/completion-time
 *
 * One rule for the completion time of an item, shared by create and update and
 * so by every bulk path (GH-1931): a status that says the work was done has
 * one, any other status has none.
 */
import { isDoneStatus } from "../../core/item/status.js";
import { runtimeFieldFlagToken } from "../../core/schema/runtime-field-values.js";
import type { RuntimeFieldCommand, RuntimeFieldDefinitionResolved, RuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolveIsoOrRelative } from "../../core/shared/time.js";
import type { ItemMetadata, ItemStatus } from "../../types/index.js";

/** Refuse a completion time for a status that does not mean the work was done, and name the statuses that do. `flag` is the option that gave the time. */
function assertDoneForCompletionTime(status: ItemStatus, registry: RuntimeStatusRegistry, flag: string): void {
  if (isDoneStatus(status, registry)) return;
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

/** Read a completion time given for an item, or refuse it and name the statuses that take one. */
export function readCompletionTime(given: string, status: ItemStatus, registry: RuntimeStatusRegistry, now: string): string {
  assertDoneForCompletionTime(status, registry, "--completed-at");
  return resolveIsoOrRelative(given, new Date(now), "completed-at");
}

/**
 * Hold a schema field that stores `completed_at` to the rule of
 * `--completed-at` for the status the write leaves, so it never dates work that
 * is not done (pm-somai8). The value stays as given: the field can limit its
 * texts, and the validation of the document judges them. An empty one stores no
 * time, which any status allows; a closure then stamps its own.
 */
export function admitCompletionField(value: unknown, fields: readonly RuntimeFieldDefinitionResolved[], commands: readonly RuntimeFieldCommand[], status: ItemStatus, registry: RuntimeStatusRegistry): void {
  if (String(value ?? "").trim() === "") return;
  const flags = fields.filter((field) => field.metadata_key === "completed_at" && field.commands.some((command) => commands.includes(command))).map((field) => runtimeFieldFlagToken(field.cli_flag));
  assertDoneForCompletionTime(status, registry, flags.join(" or "));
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
