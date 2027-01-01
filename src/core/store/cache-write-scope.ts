/**
 * @module core/store/cache-write-scope
 *
 * Lets a caller read a tracker without changing a byte of it. A read keeps
 * caches below the tracker root for the next one: the index of the items, the
 * projections of the histories, what a check verified, the log of served
 * context. Inside this scope it uses them as far as they are valid and writes
 * none (pm-gh1971). A mutation still stores what it changes, and keeps the
 * index in step with it, because that is not done for a later read.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** The entry points of the SDK are bundles of their own and share this store, like the one of protected trackers. */
const CACHE_WRITES_OFF_KEY = Symbol.for("@unbrained/pm-cli/cache-writes-off");
const registry = globalThis as typeof globalThis & { [CACHE_WRITES_OFF_KEY]?: AsyncLocalStorage<true> };
const cacheWritesOff = (registry[CACHE_WRITES_OFF_KEY] ??= new AsyncLocalStorage<true>());

/**
 * Run reads that leave the tracker exactly as it is: no cache is written,
 * repaired or removed, and no folder is created. They return what they return
 * otherwise. With a valid index they take as long, without one they read the
 * item files each time.
 */
export function runWithoutCacheWrites<T>(run: () => T): T {
  return cacheWritesOff.run(true, run);
}

/** Whether a read may keep what it derived for the next one. */
export function mayWriteCaches(): boolean {
  return cacheWritesOff.getStore() !== true;
}
