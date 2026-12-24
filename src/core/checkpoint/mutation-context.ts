/**
 * @module core/checkpoint/mutation-context
 *
 * Binds committed item effects to their bulk checkpoint without changing
 * user-provided history messages or attributing another item's side effects.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";

interface CheckpointMutationContext {
  pmRoot: string;
  itemId: string;
  checkpointId: string;
  /** History message of an effect the caller gave none, kept apart so that no writer takes it for the caller's words (pm-zm2q04). */
  historyMessage?: string;
}

const checkpointContext = new AsyncLocalStorage<CheckpointMutationContext>();

/** Carry checkpoint identity through nested lifecycle writers in this async operation only. */
export function withCheckpointMutation<T>(context: CheckpointMutationContext, operation: () => Promise<T>): Promise<T> {
  return checkpointContext.run({ ...context, pmRoot: path.resolve(context.pmRoot) }, operation);
}

/** The context of this operation, only for the matching tracker and item, whose file name can spell its id differently. */
function matchingContext(pmRoot: string, itemIds: readonly string[]): CheckpointMutationContext | undefined {
  const context = checkpointContext.getStore();
  return context?.pmRoot === path.resolve(pmRoot) && itemIds.includes(context.itemId) ? context : undefined;
}

/** Read checkpoint attribution at commit time. */
export function checkpointMutationHistoryContext(pmRoot: string, ...itemIds: string[]): Record<string, unknown> | undefined {
  const context = matchingContext(pmRoot, itemIds);
  return context === undefined ? undefined : { bulk_checkpoint: context.checkpointId };
}

/** The history message of a write: the caller's, or else the one of the bulk operation it belongs to. */
export function historyMessageOf(message: string | undefined, pmRoot: string, ...itemIds: string[]): string | undefined {
  return message ?? matchingContext(pmRoot, itemIds)?.historyMessage;
}
