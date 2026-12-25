/**
 * @module sdk/transactions/planned-close-reasons
 *
 * Refuses a batch with an update row that closes an item without the reason
 * the workspace policy requires, before its first row is written (pm-nvzuj9).
 */
import { normalizeItemId } from "../../core/item/id.js";
import { isCloseStatus, normalizeStatusInput } from "../../core/item/status.js";
import { resolveRuntimeFieldRegistry, resolveRuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import type { ItemMetadata, PmSettings } from "../../types/index.js";
import type { BulkItemMutation, BulkItemUpdateMutation } from "../item-transaction.js";
import { requireTerminalReasonWithRecovery } from "../lifecycle-policy.js";
import { assertRoutedCloseKeepsRequiredReason, describesCurrentTerminalState } from "../lifecycle/repeated-terminal-state.js";
import { settleUpdateStatus } from "../lifecycle/requested-status.js";
import { foldNullClearsIntoUnset } from "../lifecycle/shared-unset-fields.js";
import type { UpdateCommandOptions } from "../lifecycle/update.js";
import { normalizeMcpUpdateOptions } from "../runtime-input.js";

/** The stored fields that decide whether a closure repeats the state an item already has. */
type ClosedState = Pick<ItemMetadata, "status" | "close_reason" | "completed_at">;

/** What the store finds for an id: the storage id and the identity of the item's file, and the state it holds. */
interface StoredItems {
  locate(id: string): Promise<{ storageId: string; file: string } | undefined>;
  readState(id: string): Promise<ClosedState | undefined>;
}

/** The options as the update takes them: a single value for a list, and a null as the unset of its field. */
function asUpdateTakes({ options }: BulkItemUpdateMutation): UpdateCommandOptions {
  const given = { ...options } as Record<string, unknown>;
  foldNullClearsIntoUnset("update", given);
  return normalizeMcpUpdateOptions(given) as UpdateCommandOptions;
}

/** The close reason a row supplies. A schema field that stores it is written last, so its value comes before the option's. */
function suppliedReason(options: UpdateCommandOptions, fields: Readonly<Record<string, unknown>>): string | undefined {
  return [fields.close_reason, options.closeReason].find((reason): reason is string => typeof reason === "string" && reason.trim().length > 0);
}

/**
 * The item a row's id reaches. Two spellings have one key only where the store
 * finds the same file for both. After a row that `creates` an item, a spelling
 * other than the stored id is uncertain: the new item can answer to it first.
 */
async function reachedItem(id: string, creates: boolean, stored: StoredItems, settings: PmSettings): Promise<{ key: string; uncertain: boolean }> {
  const found = await stored.locate(id);
  return found === undefined ? { key: normalizeItemId(id, settings.id_prefix), uncertain: false } : { key: found.file, uncertain: creates && found.storageId !== id };
}

/** True when an update without a status can change why or when its closed item was closed. */
function canCorrectClosure(options: UpdateCommandOptions, fields: Readonly<Record<string, unknown>>): boolean {
  return [options.completedAt, options.closeReason, options.unset, fields.completed_at, fields.close_reason].some((value) => value !== undefined);
}

/**
 * Raise the refusal the update itself would raise under a policy that requires close reasons.
 *
 * A row is judged only where the state of its item is certain: as stored, or
 * as an earlier update row sets it. Any other row, such as one after a create
 * or a finalization of the same item, or one that repeats a closure an earlier
 * row edits, is refused by its own write, which undoes the rows before it.
 */
export async function assertPlannedCloseReasons(
  mutations: readonly BulkItemMutation[],
  settings: PmSettings,
  stored: StoredItems,
  forRow: (mutation: BulkItemMutation, index: number, judge: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const fieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  // An item whose status an earlier row changes, with its state when that row alone decides it.
  const planned = new Map<string, ClosedState | undefined>();
  // Items whose closure an earlier row can have corrected, without a status.
  const edited = new Set<string>();
  const stateBefore = async (id: string, key: string): Promise<ClosedState | undefined> => {
    if (planned.has(key)) return planned.get(key);
    const state = await stored.readState(id);
    return state !== undefined && edited.has(key) && isCloseStatus(state.status, statusRegistry) ? undefined : state;
  };
  const judge = async (mutation: BulkItemUpdateMutation, key: string): Promise<void> => {
    const { options, runtimeFieldUpdates: fields } = settleUpdateStatus(asUpdateTakes(mutation), fieldRegistry, statusRegistry, false);
    if (options.status === undefined) {
      if (canCorrectClosure(options, fields)) edited.add(key);
      return;
    }
    const status = normalizeStatusInput(options.status, statusRegistry);
    if (status === statusRegistry.close_status) {
      assertRoutedCloseKeepsRequiredReason({ options, settings });
      const state = await stateBefore(mutation.id, key);
      const repeats = state === undefined || describesCurrentTerminalState(state, options, { statusRegistry, settings });
      if (!repeats) requireTerminalReasonWithRecovery({ explicit: suppliedReason(options, fields), message: options.message }, true, { operation: "update" });
    }
    planned.set(key, status === undefined || status === statusRegistry.close_status ? undefined : { status });
  };
  let creates = false;
  for (const [index, mutation] of mutations.entries()) {
    creates ||= mutation.op === "create";
    const { key, uncertain } = await reachedItem(mutation.id, creates, stored, settings);
    if (uncertain) planned.set(key, undefined);
    if (mutation.op === "update") await forRow(mutation, index, () => judge(mutation, key));
    // Releasing a claim leaves the state of the item as it is.
    else if (mutation.op !== "release") planned.set(key, undefined);
  }
}
