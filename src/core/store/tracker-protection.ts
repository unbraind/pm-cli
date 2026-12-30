/**
 * @module core/store/tracker-protection
 *
 * Remembers, for one invocation, the trackers that the running pm must leave
 * unchanged because their project pins another version. A command that only reads
 * runs there; what pm itself would add beside the read is left out (pm-cqbh53).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";

const protectedRoots = new AsyncLocalStorage<Set<string>>();

/** Run one invocation with a set of protected trackers of its own. */
export function runWithTrackerProtection<T>(run: () => T): T {
  return protectedRoots.run(new Set(), run);
}

/** Leave a tracker unchanged for the rest of this invocation. */
export function protectTracker(pmRoot: string): void {
  protectedRoots.getStore()?.add(path.resolve(pmRoot));
}

/** Whether this invocation has to leave a tracker unchanged. */
export function isTrackerProtected(pmRoot: string): boolean {
  return protectedRoots.getStore()?.has(path.resolve(pmRoot)) === true;
}
