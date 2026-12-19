/**
 * Test helpers for lock paths. On Linux, lock acquisition and the lock sweep
 * reach entries through a held descriptor on the verified lock directory
 * (`/proc/self/fd/<n>/<entry>`, pm-jd2zim), so an fs mock keyed to a tracker
 * lock path must also recognise that descriptor form.
 */
import path from "node:path";
import {
  bindConfinedLockDirectory,
  type ConfinedLockDirectory,
} from "../../src/core/lock/lock-confinement.js";

const BOUND_ENTRY = /^\/proc\/self\/fd\/\d+\/(.+)$/u;

/**
 * Whether an fs call's target names `trackerPath`, either directly or through
 * a bound lock directory. A bound target names the entry by its path below
 * the lock directory, so it matches when the tracker path ends with it.
 */
export function targetsLockPath(target: unknown, trackerPath: string): boolean {
  const value = String(target);
  if (value === trackerPath) return true;
  const bound = BOUND_ENTRY.exec(value)?.[1];
  if (bound === undefined) return false;
  const portable = trackerPath.split(path.sep).join("/");
  return portable.endsWith(`/${bound}`);
}

/**
 * An unbound confined directory for `lockPath` (tracker root two levels up,
 * as `getLockPath` lays it out), for tests that drive lock internals directly.
 * Unbound directories hold no descriptor, so nothing needs closing.
 */
export function unboundLockDirectory(lockPath: string, id: string): Promise<ConfinedLockDirectory> {
  return bindConfinedLockDirectory(path.dirname(path.dirname(lockPath)), lockPath, id, "darwin");
}
