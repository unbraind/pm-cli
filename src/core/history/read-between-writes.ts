/**
 * @module core/history/read-between-writes
 *
 * Reads what a lock protects, such as an item together with its history, without
 * taking that lock, for checks that must not write a lock file either (pm-gh1971).
 */
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isLockHeld } from "../lock/lock.js";
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";

const RETRY_DELAY_MS = 25;

/** What a lock protects, and the file every one of its writers changes. */
export interface ProtectedState {
  /** Tracker root that holds the lock. */
  pmRoot: string;
  /** Name of the lock: the id of an item, or that of a store. */
  lockId: string;
  /** File each writer under this lock changes: for an item its history. */
  file: string;
  /** How long other writers are waited for. */
  waitMs: number;
}

/** The revision of the protected file, or the reason there is none, or undefined while a writer holds the lock. */
async function observeUnlocked({ pmRoot, lockId, file }: ProtectedState): Promise<string | undefined> {
  if (await isLockHeld(pmRoot, lockId)) return undefined;
  return fs.stat(file, { bigint: true }).then(
    ({ dev, ino, size, mtimeNs, ctimeNs }) => [dev, ino, size, mtimeNs, ctimeNs].join(":"),
    (error: unknown) => String((error as { code?: unknown }).code),
  );
}

/**
 * Run a read that no writer interleaves. A writer holds the lock from its first byte to its last and always changes
 * the protected file, so a read between two looks that see no lock and the same file saw one state. It is repeated
 * until it did, also when it failed, because a half-written state can fail as well. After `waitMs` of other writers it refuses with `lock_conflict`, as waiting for the lock does, because
 * neither state could be told from damage.
 */
export async function readBetweenWrites<T>(state: ProtectedState, read: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + state.waitMs;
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
      throw new PmCliError(`${state.lockId} was being written for ${state.waitMs} ms, so no undisturbed state of it could be read.`, EXIT_CODE.CONFLICT, {
        code: "lock_conflict",
        required: `Repeat the read when the writer of ${state.lockId} has finished.`,
      });
    }
    await delay(RETRY_DELAY_MS);
  }
}
