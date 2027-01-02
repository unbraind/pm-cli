/**
 * @module core/store/cache-write-scope
 *
 * Lets a caller read a tracker without changing a byte of it. A read keeps
 * caches below the tracker root for the next one: the index of the items, the
 * projections of the histories, what a check verified, the log of served
 * context. Inside this scope it uses them as far as they are valid and writes
 * none (pm-gh1971). Work that writes on purpose, such as a mutation or a
 * rebuild of an index, leaves the scope and runs as it does without it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { resolvePhysicalPath } from "./paths.js";

/** What reads inside the scope found out for those that follow them. */
interface QuietReads {
  /** Places of the trackers, with every link followed, whose items a read found otherwise than the published index has them. */
  unpublished: Set<string>;
}

/** The entry points of the SDK are bundles of their own and share this store, like the one of protected trackers. */
const QUIET_READS_KEY = Symbol.for("@unbrained/pm-cli/quiet-reads");
const registry = globalThis as typeof globalThis & { [QUIET_READS_KEY]?: AsyncLocalStorage<QuietReads> };
const quietReads = (registry[QUIET_READS_KEY] ??= new AsyncLocalStorage<QuietReads>());

/**
 * Run reads that leave the tracker exactly as it is: no cache is written,
 * repaired or removed, and no folder is created. They return what they return
 * otherwise. With a valid index they take as long, without one they read the
 * item files each time.
 */
export function runWithoutCacheWrites<T>(run: () => T): T {
  return quietReads.run(quietReads.getStore() ?? { unpublished: new Set() }, run);
}

/** Run work that was asked to write, such as a mutation, a reindex or a rebuild, outside the scope of its caller. */
export function runWithCacheWrites<T>(run: () => T): T {
  return quietReads.exit(run);
}

/** Whether a read may keep what it derived for the next one. */
export function mayWriteCaches(): boolean {
  return quietReads.getStore() === undefined;
}

/** Remember that a read saw items the published index does not have like that. Any other read would publish them. */
export function noteUnpublishedItems(pmRoot: string): void {
  quietReads.getStore()?.unpublished.add(resolvePhysicalPath(pmRoot));
}

/** Whether the published index, and so its cursor, describes other items than a read before this one returned. */
export function hasUnpublishedItems(pmRoot: string): boolean {
  return quietReads.getStore()?.unpublished.has(resolvePhysicalPath(pmRoot)) === true;
}
