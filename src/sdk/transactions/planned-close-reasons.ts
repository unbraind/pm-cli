/**
 * @module sdk/transactions/planned-close-reasons
 *
 * Refuses a batch with an update row that closes an item without the reason
 * the workspace policy requires, before its first row is written (pm-nvzuj9).
 */
import { normalizeItemId } from "../../core/item/id.js";
import { isCloseStatus } from "../../core/item/status.js";
import { resolveRuntimeFieldRegistry, resolveRuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import type { ItemMetadata, PmSettings } from "../../types/index.js";
import type { BulkItemMutation, BulkItemUpdateMutation } from "../item-transaction.js";
import { requireTerminalReasonWithRecovery } from "../lifecycle-policy.js";
import { assertRoutedCloseKeepsRequiredReason, describesCurrentTerminalState } from "../lifecycle/repeated-terminal-state.js";
import { settleUpdateStatus } from "../lifecycle/requested-status.js";
import { foldNullClearsIntoUnset } from "../lifecycle/shared-unset-fields.js";
import type { UpdateCommandOptions } from "../lifecycle/update.js";
import { normalizeMcpUpdateOptions, splitExpectHashInput } from "../runtime-input.js";

/** The stored fields that decide whether a closure repeats the state an item already has. */
type ClosedState = Pick<ItemMetadata, "status" | "close_reason" | "completed_at">;

/** An item the store finds for an id: its storage id, the identity of its file, and the state it holds. */
interface StoredItem {
  storageId: string;
  file: string;
  readState(): Promise<ClosedState>;
}

/** The options as the update takes them: by the author of the batch, without its revision guard, a single value for a list, and a null as the unset of its field. */
function asUpdateTakes({ options }: BulkItemUpdateMutation, author: string): UpdateCommandOptions {
  const given = { ...splitExpectHashInput(options as Record<string, unknown>).dispatchArgs, author };
  foldNullClearsIntoUnset("update", given);
  return normalizeMcpUpdateOptions(given) as UpdateCommandOptions;
}

/** The close reason a row supplies. A schema field that stores it is written last, so its value comes before the option's. */
function suppliedReason(options: UpdateCommandOptions, fields: Readonly<Record<string, unknown>>): string | undefined {
  return [fields.close_reason, options.closeReason].find((reason): reason is string => typeof reason === "string" && reason.trim().length > 0);
}

/**
 * Raise the refusal the update itself would raise under a policy that requires close reasons.
 *
 * Only the first row of a batch that can change an item's state is judged here,
 * from the state the item is stored in. Any other row is refused by its own
 * write, which undoes the rows before it. So is a row whose id can reach an item that an
 * earlier row creates, unless the id is the stored one, which comes first.
 */
export async function assertPlannedCloseReasons(
  mutations: readonly BulkItemMutation[],
  { settings, author }: { settings: PmSettings; author: string },
  stored: { locate(id: string): Promise<StoredItem | undefined> },
  forRow: (mutation: BulkItemMutation, index: number, judge: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const fieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  const judge = async (mutation: BulkItemUpdateMutation, item: StoredItem): Promise<void> => {
    const { options, runtimeFieldUpdates: fields } = settleUpdateStatus(asUpdateTakes(mutation, author), fieldRegistry, statusRegistry, false);
    if (options.status === undefined || !isCloseStatus(options.status, statusRegistry)) return;
    assertRoutedCloseKeepsRequiredReason({ options, settings });
    if (describesCurrentTerminalState(await item.readState(), options, { statusRegistry, settings })) return;
    requireTerminalReasonWithRecovery({ explicit: suppliedReason(options, fields), message: options.message }, true, { operation: "update", status: statusRegistry.close_status });
  };
  // Files of the items that earlier rows can change the state of, which a release does not. Several spellings can reach one file.
  const reached = new Set<string>();
  const created = new Set<string>();
  for (const [index, mutation] of mutations.entries()) {
    const item = await stored.locate(mutation.id);
    const prefixedId = normalizeItemId(mutation.id, settings.id_prefix);
    if (mutation.op === "create") created.add(prefixedId);
    if (item === undefined || mutation.op === "create" || mutation.op === "release") continue;
    const isFirst = !reached.has(item.file) && (item.storageId === mutation.id.trim().replace(/^#/u, "") || !created.has(prefixedId));
    if (mutation.op === "update" && isFirst) await forRow(mutation, index, () => judge(mutation, item));
    reached.add(item.file);
  }
}
