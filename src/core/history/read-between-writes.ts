/**
 * @module core/history/read-between-writes
 *
 * Reads an item together with its history without taking the lock of the item,
 * for checks that must not write a lock file either (pm-gh1971).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hasUnexpiredLockOwner } from "../lock/lock.js";
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";

const RETRY_DELAY_MS = 25;

/** The revision of a history, or the reason there is none, or undefined while a writer holds the lock of its item. */
async function observeUnlockedHistory(pmRoot: string, id: string): Promise<string | undefined> {
  if (await hasUnexpiredLockOwner(pmRoot, id, "")) return undefined;
  return fs.stat(path.join(pmRoot, "history", `${id}.jsonl`), { bigint: true }).then(
    ({ dev, ino, size, mtimeNs, ctimeNs }) => [dev, ino, size, mtimeNs, ctimeNs].join(":"),
    (error: unknown) => String((error as { code?: unknown }).code),
  );
}

/**
 * Run a read of an item and its history that no writer interleaves. A writer holds the lock of the item from its first
 * byte to its last and always writes the history, so a read between two looks that see no lock and the same history
 * saw one state. It is repeated until it did. After `waitMs` of other writers it refuses with `lock_conflict`, as
 * waiting for the lock does, because neither state could be told from damage.
 */
export async function readBetweenWrites<T>(pmRoot: string, id: string, waitMs: number, read: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const before = await observeUnlockedHistory(pmRoot, id);
    if (before !== undefined) {
      const result = await read();
      if ((await observeUnlockedHistory(pmRoot, id)) === before) return result;
    }
    if (Date.now() >= deadline) {
      throw new PmCliError(`Item ${id} was being written for ${waitMs} ms, so its history could not be compared with it.`, EXIT_CODE.CONFLICT, {
        code: "lock_conflict",
        item_id: id,
        required: "Repeat the check when the writer of the item has finished.",
      });
    }
    await delay(RETRY_DELAY_MS);
  }
}
