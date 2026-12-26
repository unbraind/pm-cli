/**
 * @module core/extensions/callback-scope
 *
 * Runs extension code outside the scopes of the write that calls it: the exact
 * item lookup the write is pinned to, and the checkpoint or transaction step it
 * is attributed to.
 */
import { outsideMutationAttribution } from "../checkpoint/mutation-context.js";
import { outsideExactItemLookup } from "../store/exact-item-lookup-scope.js";

/** Run extension code, and every continuation it starts, as the same code runs outside any write. */
export function runAsExtensionCallback<T>(callback: () => T): T {
  return outsideExactItemLookup(() => outsideMutationAttribution(callback));
}
