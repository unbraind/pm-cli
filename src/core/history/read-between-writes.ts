/**
 * @module core/history/read-between-writes
 *
 * Reads what a lock protects, such as an item together with its history, without
 * taking that lock, for checks that must not write a lock file either (pm-gh1971).
 */
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isLockHeld, resolveLockWaitMs } from "../lock/lock.js";
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";

const RETRY_DELAY_MS = 25;

/** What a lock protects, and the files its writers change. */
export interface ProtectedState {
  /** Tracker root that holds the lock. */
  pmRoot: string;
  /** Name of the lock: the id of an item, or that of a store. Several when any of them can protect what is read. */
  lockId: string | readonly string[];
  /**
   * Files and folders a writer under this lock changes, one of them in every case: for an item its history. A writer
   * that fails takes its changes back, which only the other files show.
   */
  files: readonly string[];
  /** How long other writers are waited for, unless `PM_LOCK_WAIT_MS` says otherwise, as it does for who takes the lock. */
  waitMs: number;
}

/** The revision of a file, or the reason there is none. */
async function revisionOf(file: string): Promise<string> {
  return fs.stat(file, { bigint: true }).then(
    ({ dev, ino, size, mtimeNs, ctimeNs }) => [dev, ino, size, mtimeNs, ctimeNs].join(":"),
    (error: unknown) => String((error as { code?: unknown }).code),
  );
}

/** The revisions of the protected files, or undefined while a writer holds the lock. */
async function observeUnlocked({ pmRoot, lockId, files }: ProtectedState): Promise<string | undefined> {
  for (const id of [lockId].flat()) if (await isLockHeld(pmRoot, id)) return undefined;
  return (await Promise.all(files.map(revisionOf))).join(" ");
}

/**
 * Run a read that no writer interleaves. A writer holds the lock from its first byte to its last and always changes
 * one of the protected files, so a read between two looks that see no lock and the same files saw one state. It is repeated
 * until it did, also when it failed, because a half-written state can fail as well. After `waitMs` of other writers it refuses with `lock_conflict`, as waiting for the lock does, because
 * neither state could be told from damage.
 */
export async function readBetweenWrites<T>(state: ProtectedState, read: () => Promise<T>): Promise<T> {
  const waitMs = resolveLockWaitMs(state.waitMs);
  const deadline = Date.now() + waitMs;
  for (;;) {
    const before = await observeUnlocked(state);
    if (before !== undefined) {
      const [outcome] = await Promise.allSettled([read()]);
      if ((await observeUnlocked(state)) === before) {
        if (outcome.status === "rejected") throw outcome.reason;
        return outcome.value;
      }
    }
    if (Date.now() >= deadline) {
      const name = [state.lockId].flat().join(" or ");
      throw new PmCliError(`${name} was being written for ${waitMs} ms, so no undisturbed state of it could be read.`, EXIT_CODE.CONFLICT, {
        code: "lock_conflict",
        required: `Repeat the read when the writer of ${name} has finished.`,
      });
    }
    await delay(RETRY_DELAY_MS);
  }
}
