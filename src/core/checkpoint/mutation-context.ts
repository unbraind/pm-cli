/**
 * @module core/checkpoint/mutation-context
 *
 * Binds committed item effects to their bulk checkpoint or transaction step
 * without changing user-provided history messages or attributing another
 * item's side effects.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";

interface MutationTarget {
  pmRoot: string;
  itemId: string;
}

interface MutationAttribution extends MutationTarget {
  /** History message of an effect the caller gave none, kept apart so that no writer takes it for the caller's words (pm-zm2q04). */
  historyMessage?: string;
  /** What the history entry says about the operation, whatever message it has. */
  historyContext: Record<string, unknown>;
}

const mutationAttribution = new AsyncLocalStorage<MutationAttribution | undefined>();

/** Carry an attribution through nested lifecycle writers in this async operation only. */
function withAttribution<T>(attribution: MutationAttribution, operation: () => Promise<T>): Promise<T> {
  return mutationAttribution.run({ ...attribution, pmRoot: path.resolve(attribution.pmRoot) }, operation);
}

/**
 * Run `operation`, and every continuation it starts, without an attribution. An
 * extension callback can write the same item on its own account, also after the
 * attributed write returned, and a rollback must not take that for the step's.
 */
export function outsideMutationAttribution<T>(operation: () => T): T {
  return mutationAttribution.run(undefined, operation);
}

/** Reads something inside the attribution of the operation that made the reader, wherever it is called. */
export type AttributedReader = <V>(read: () => V) => V;

/** Keep the attribution of this operation for a later read from code that runs outside it. */
export function attributedReader(): AttributedReader {
  const own = mutationAttribution.getStore();
  return (read) => mutationAttribution.run(own, read);
}

/**
 * Run one locked write outside the attribution that covers it. Whatever the
 * write calls, extension code included, then writes on its own account. The
 * write names its own entry through the reader it is given.
 */
export function withOwnAttribution<T>(write: (attributed: AttributedReader) => T): T {
  const attributed = attributedReader();
  return outsideMutationAttribution(() => write(attributed));
}

/** Attribute the writes to one item to the bulk checkpoint that covers them. */
export function withCheckpointMutation<T>({ checkpointId, ...target }: MutationTarget & { checkpointId: string; historyMessage?: string }, operation: () => Promise<T>): Promise<T> {
  return withAttribution({ ...target, historyContext: { bulk_checkpoint: checkpointId } }, operation);
}

/** Attribute the writes to one item to a transaction step. Its marker is the history message only where the row gives none (pm-nvzuj9). */
export function withTransactionStepMutation<T>({ marker, ...target }: MutationTarget & { marker: string }, operation: () => Promise<T>): Promise<T> {
  return withAttribution({ ...target, historyMessage: marker, historyContext: { item_transaction_step: marker } }, operation);
}

/** The attribution of this operation, only for the matching tracker and item, whose file name can spell its id differently. */
function matchingContext(pmRoot: string, itemIds: readonly string[]): MutationAttribution | undefined {
  const context = mutationAttribution.getStore();
  return context?.pmRoot === path.resolve(pmRoot) && itemIds.includes(context.itemId) ? context : undefined;
}

/** Read the attribution at commit time. */
export function attributedHistoryContext(pmRoot: string, ...itemIds: string[]): Record<string, unknown> | undefined {
  return matchingContext(pmRoot, itemIds)?.historyContext;
}

/** The history message of a write: the caller's, or else the one of the bulk operation or transaction step it belongs to. */
export function historyMessageOf(message: string | undefined, pmRoot: string, ...itemIds: string[]): string | undefined {
  return message ?? matchingContext(pmRoot, itemIds)?.historyMessage;
}
