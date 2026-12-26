/**
 * @module core/store/exact-item-lookup-scope
 *
 * Holds the exact item lookup scope a proven write runs under, and lets extension callbacks leave it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";

const exactLookups = new AsyncLocalStorage<ReadonlyArray<{ pmRoot: string; id: string; operand: string | undefined }>>();

/**
 * Run `operation` with `id` resolved as exactly that storage id. Inside it,
 * every store lookup of that operand in `pmRoot` (the item and its history
 * subject) skips the prefix and spelling fallbacks, so a writer that proved
 * which stored item it means (transaction rollback, a re-apply, a staged
 * preview read) never reaches another item that answers to the same operand.
 * `operand` is another spelling that reached the item before and has to keep
 * reaching it, although an item created since may answer to it first.
 */
export function runWithExactItemLookup<T>(pmRoot: string, id: string, operation: () => Promise<T>, operand?: string): Promise<T> {
  return exactLookups.run([...(exactLookups.getStore() ?? []), { pmRoot: path.resolve(pmRoot), id, operand: operand?.trim() }], operation);
}

/** The storage id a lookup of `rawId` in `pmRoot` is pinned to, by the id itself or by the operand that reached it. */
export function pinnedStorageId(pmRoot: string, rawId: string): string | undefined {
  if (isExactItemLookup(pmRoot, rawId)) return rawId;
  const root = path.resolve(pmRoot);
  return (exactLookups.getStore() ?? []).find((scope) => scope.pmRoot === root && scope.operand === rawId.trim())?.id;
}

/** Whether a lookup of `rawId` in `pmRoot` runs inside `runWithExactItemLookup` for exactly that operand. */
export function isExactItemLookup(pmRoot: string, rawId: string): boolean {
  const root = path.resolve(pmRoot);
  return (exactLookups.getStore() ?? []).some((scope) => scope.pmRoot === root && scope.id === rawId);
}

/**
 * Run `operation`, and every continuation it starts, with no exact lookup scope. An exact scope pins only the write
 * it was opened for; extension code a write calls (hooks, mutation guards and the guard SDK's reads) resolves its own
 * operands exactly as the same code does outside that write.
 */
export function outsideExactItemLookup<T>(operation: () => T): T {
  // An explicit empty scope, not exit(): under the async_hooks storage (Node 22's default) exit() only disables the
  // store, so a nested runWithExactItemLookup re-enables it and restores the surrounding pin when it returns.
  return exactLookups.run([], operation);
}
