/**
 * @module core/store/tracker-protection
 *
 * Remembers, for one invocation, the trackers that the running pm must leave
 * unchanged because their project pins another version. A command that only reads
 * runs there; what pm itself would add beside the read is left out (pm-cqbh53).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { resolvePhysicalPath } from "./paths.js";

/**
 * Places of the protected trackers, with every link followed, so each name of a tracker
 * counts. The entry points of the SDK are bundles of their own and share this store: a
 * reader of one leaves a tracker unchanged that was protected through another.
 */
const PROTECTED_ROOTS_KEY = Symbol.for("@unbrained/pm-cli/protected-tracker-roots");
const registry = globalThis as typeof globalThis & { [PROTECTED_ROOTS_KEY]?: AsyncLocalStorage<Set<string>> };
const protectedRoots = (registry[PROTECTED_ROOTS_KEY] ??= new AsyncLocalStorage<Set<string>>());

/** Run one invocation with a set of protected trackers of its own. */
export function runWithTrackerProtection<T>(run: () => T): T {
  return protectedRoots.run(new Set(), run);
}

/** Leave a tracker unchanged for the rest of this invocation. */
export function protectTracker(pmRoot: string): void {
  protectedRoots.getStore()?.add(resolvePhysicalPath(pmRoot));
}

/** Whether this invocation has to leave a tracker unchanged. */
export function isTrackerProtected(pmRoot: string): boolean {
  const roots = protectedRoots.getStore();
  return roots !== undefined && roots.size > 0 && roots.has(resolvePhysicalPath(pmRoot));
}
