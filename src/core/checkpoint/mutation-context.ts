/**
 * @module core/checkpoint/mutation-context
 *
 * Binds committed item effects to their bulk checkpoint or transaction step
 * without changing user-provided history messages. Writes to another item are
 * attributed only where the command itself makes them as a consequence of its
 * change, and a transaction step records those items first.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import type { ItemDocument } from "../../types/index.js";

interface MutationTarget {
  pmRoot: string;
  itemId: string;
}

/** What an operation is about to do to another item as a consequence. A rollback recognises it by these values. */
export interface DependentChange {
  /** The id the item itself has. */
  id: string;
  /** The status that the write gives it. */
  status: string;
  /** The note that the write leaves on it. */
  note: string;
  /** Every item it waited for, whichever side holds the link. */
  blockers: readonly string[];
}

/** Records which other items an operation changes as a consequence, so that they can be undone with it. */
export interface DependentRecorder {
  /** Record them durably before the first one is written. */
  announce: (changes: readonly DependentChange[]) => Promise<void>;
  /** Record one again under its lock, where it is no longer what was recorded, or answer why it stays as it is. */
  confirm: (change: DependentChange, document: ItemDocument) => Promise<DependentRefusal | undefined>;
}

/** Why a step leaves a dependent alone: another item took its id, or somebody blocked it since the step named it. */
export type DependentRefusal = "another_item" | "blocked_later";

interface MutationAttribution extends MutationTarget {
  /** History message of an effect the caller gave none, kept apart so that no writer takes it for the caller's words (pm-zm2q04). */
  historyMessage?: string;
  /** What the history entry says about the operation, whatever message it has. */
  historyContext: Record<string, unknown>;
  dependents?: DependentRecorder;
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
export function withTransactionStepMutation<T>({ marker, ...target }: MutationTarget & Pick<MutationAttribution, "dependents"> & { marker: string }, operation: () => Promise<T>): Promise<T> {
  return withAttribution({ ...target, historyMessage: marker, historyContext: { item_transaction_step: marker } }, operation);
}

/** The attribution of this operation, only for the matching tracker and item, whose file name can spell its id differently. */
function matchingContext(pmRoot: string, itemIds: readonly string[]): MutationAttribution | undefined {
  const context = mutationAttribution.getStore();
  return context?.pmRoot === path.resolve(pmRoot) && itemIds.includes(context.itemId) ? context : undefined;
}

/** Makes the writes to the dependents of a change. */
export interface DependentWriter {
  /** Run the write to one of them. */
  write: <T>(dependentId: string, write: () => Promise<T>) => Promise<T>;
  /** Called by that write once it holds the lock, before it changes the document, which it leaves alone where this answers a reason. */
  confirm: DependentRecorder["confirm"];
}

/**
 * Announce the other items that a committed change of `itemIds` is about to
 * change as a consequence, such as the dependents a closure unblocks, and
 * answer how to run those writes. Within a transaction step they become a part
 * of the step: its journal names them before the first one is written, and
 * their history names the step, so a rollback finds and undoes them
 * (pm-22pvb2). Anywhere else the writes stay without an attribution.
 */
export async function announceDependentWrites(pmRoot: string, itemIds: readonly string[], changes: readonly DependentChange[]): Promise<DependentWriter> {
  const context = matchingContext(pmRoot, itemIds);
  if (context?.dependents === undefined) return { write: (_dependentId, write) => write(), confirm: async () => undefined };
  const { historyContext, dependents } = context;
  // Also where there is none: a step that names none has none to finish, whoever blocks an item on the closed one later.
  await dependents.announce(changes);
  return { write: (itemId, write) => withAttribution({ pmRoot, itemId, historyContext }, write), confirm: dependents.confirm };
}

/** Read the attribution at commit time. */
export function attributedHistoryContext(pmRoot: string, ...itemIds: string[]): Record<string, unknown> | undefined {
  return matchingContext(pmRoot, itemIds)?.historyContext;
}

/** The history message of a write: the caller's, or else the one of the bulk operation or transaction step it belongs to. */
export function historyMessageOf(message: string | undefined, pmRoot: string, ...itemIds: string[]): string | undefined {
  return message ?? matchingContext(pmRoot, itemIds)?.historyMessage;
}
