/**
 * @module sdk/transactions/planned-close-reasons
 *
 * Refuses a batch with an update row that closes an item without the reason
 * the workspace policy requires, before its first row is written (pm-nvzuj9).
 */
import { normalizeItemId } from "../../core/item/id.js";
import { normalizeStatusInput } from "../../core/item/status.js";
import { collectRuntimeUpdateFieldValues } from "../../core/schema/runtime-field-values.js";
import { resolveRuntimeFieldRegistry, resolveRuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import type { ItemMetadata, PmSettings } from "../../types/index.js";
import type { BulkItemMutation, BulkItemUpdateMutation } from "../item-transaction.js";
import { requireTerminalReason } from "../lifecycle-policy.js";
import { describesCurrentTerminalState } from "../lifecycle/repeated-terminal-state.js";
import { settleRequestedStatus } from "../lifecycle/requested-status.js";
import type { UpdateCommandOptions } from "../lifecycle/update.js";

/** The stored fields that decide whether a closure repeats the state an item already has. */
type ClosedState = Pick<ItemMetadata, "status" | "close_reason" | "completed_at">;

/**
 * Raise the refusal the update itself would raise under a policy that requires close reasons.
 *
 * A row is judged only where the state of its item is certain: as stored, or
 * open because an earlier update row says so. Any other row, such as one after
 * a create or a finalization of the same item, is refused by its own write,
 * which undoes the rows before it.
 */
export async function assertPlannedCloseReasons(
  mutations: readonly BulkItemMutation[],
  settings: PmSettings,
  readState: (id: string) => Promise<ClosedState | undefined>,
  forRow: (mutation: BulkItemMutation, index: number, judge: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const fieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  // An item an earlier row changes, with its state when that row alone decides it.
  const planned = new Map<string, ClosedState | undefined>();
  const judge = async (mutation: BulkItemUpdateMutation, key: string): Promise<void> => {
    // The batch admitted the types of these options before.
    const options = mutation.options as UpdateCommandOptions;
    const fields = collectRuntimeUpdateFieldValues(mutation.options as Record<string, unknown>, fieldRegistry);
    const requested = settleRequestedStatus(options.status, fields, statusRegistry);
    if (requested === undefined) return;
    const status = normalizeStatusInput(requested, statusRegistry);
    if (status === statusRegistry.close_status) {
      const state = planned.has(key) ? planned.get(key) : await readState(mutation.id);
      const repeats = state === undefined || describesCurrentTerminalState(state, options, { statusRegistry, settings });
      // A schema field that stores the close reason is written last, so its value is the evidence before the option's.
      const explicit = [fields.close_reason, options.closeReason].find((reason) => typeof reason === "string" && reason.trim().length > 0) as string | undefined;
      if (!repeats) requireTerminalReason({ explicit, message: options.message }, true);
    }
    planned.set(key, status === undefined || status === statusRegistry.close_status ? undefined : { status });
  };
  for (const [index, mutation] of mutations.entries()) {
    const key = normalizeItemId(mutation.id, settings.id_prefix);
    if (mutation.op === "update") await forRow(mutation, index, () => judge(mutation, key));
    else planned.set(key, undefined);
  }
}
