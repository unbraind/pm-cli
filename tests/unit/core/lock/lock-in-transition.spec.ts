import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireLock, acquireLockLease } from "../../../../src/core/lock/lock.js";
import { renderPmCommand } from "../../../../src/core/shared/command-line.js";
import { getLockPath } from "../../../../src/core/store/paths.js";
import { targetsLockPath } from "../../../helpers/lockPaths.js";
import { withTempDir } from "../../../helpers/temp.js";

const ID = "pm-a";
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", platform);
});

/** Leave a lock file with this content and age behind. */
async function leaveLock(root: string, content: string, ageMs = 0): Promise<string> {
  const lockPath = getLockPath(root, ID);
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  await fs.writeFile(lockPath, content);
  const written = new Date(Date.now() - ageMs);
  await fs.utimes(lockPath, written, written);
  return lockPath;
}

describe("a lock that is only now being written (pm-w35ygc)", () => {
  it("is waited for, so neither its owner nor the waiting writer fails", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const first = await acquireLockLease(root, ID, 60, "first");
      const lockPath = getLockPath(root, ID);
      const content = await fs.readFile(lockPath, "utf8");
      // The file is empty for a moment, as between its creation and its first content, and then half written.
      await fs.writeFile(lockPath, "");
      const order: string[] = [];
      const second = acquireLockLease(root, ID, 60, "second", false, false, 5_000).then((lease) => {
        order.push("second");
        return lease;
      });
      await sleep(150);
      await fs.writeFile(lockPath, content.slice(0, 40));
      await sleep(150);
      await fs.writeFile(lockPath, content);
      await first.fence(async () => { order.push("first"); });
      await first.release();
      await (await second).fence(async () => { order.push("second writes"); });
      await (await second).release();
      expect(order).toEqual(["first", "second", "second writes"]);
    });
  });

  it("is no obstacle when its owner releases it while it is judged", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const lockPath = await leaveLock(root, "");
      const lstat = fs.lstat.bind(fs);
      let judged = 0;
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: Parameters<typeof fs.lstat>) => {
        // The check of the path comes first, and the age of the file second.
        if (targetsLockPath(args[0], lockPath) && ++judged === 2) await fs.rm(lockPath);
        return lstat(...args);
      }) as typeof fs.lstat);
      await (await acquireLock(root, ID, 60, "writer", false, false, 0))();
      expect(judged).toBeGreaterThan(1);
    });
  });

  it("refuses as a conflict that says why the owner is unknown, also with force", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const lockPath = await leaveLock(root, "");
      for (const force of [false, true]) {
        await expect(acquireLock(root, ID, 60, "writer", force, false, 0)).rejects.toMatchObject({
          code: "lock_conflict",
          message: `Item ${ID} is locked (owner unknown: lock_info_invalid_json)`,
          context: { reason: "lock_info_invalid_json" },
        });
      }
      expect(await fs.readFile(lockPath, "utf8")).toBe("");
    });
  });

  it("is recovered as before once the file is older, which a date ahead of the clock does not say", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const lockPath = await leaveLock(root, "", -60_000);
      // Both steps act on this tracker, not on the one the current directory selects.
      const inspect = renderPmCommand(["--pm-path", path.relative(process.cwd(), root), "gc", "--scope", "locks", "--dry-run"]);
      const removal = ` When no pm command is running any more, remove ${path.relative(process.cwd(), lockPath)}.`;
      // Where the lock belongs to no tracker, as in a Git directory, pm gc cannot run.
      await expect(acquireLock(root, ID, 60, "writer", false, false, 0)).rejects.toMatchObject({
        code: "lock_conflict",
        context: { required: expect.stringContaining(`expected.${removal}`) },
      });
      await fs.writeFile(path.join(root, "settings.json"), "{}");
      await expect(acquireLock(root, ID, 60, "writer", false, false, 0)).rejects.toMatchObject({
        code: "lock_conflict",
        context: { required: expect.stringContaining(`expected. Inspect stale receipts with ${inspect}.${removal}`) },
      });
      // A program can wait in a directory that is removed meanwhile, and still learns what holds the lock.
      vi.spyOn(process, "cwd").mockImplementation(() => {
        throw Object.assign(new Error("no current directory"), { code: "ENOENT" });
      });
      const refusal = await acquireLock(root, ID, 60, "writer", false, false, 0).catch((error: unknown) => error);
      vi.restoreAllMocks();
      expect(refusal).toMatchObject({
        code: "lock_conflict",
        context: {
          required: expect.stringContaining(`${renderPmCommand(["--pm-path", root, "gc", "--scope", "locks", "--dry-run"])}. When no pm command is running any more, remove ${lockPath}.`),
          recovery: { retry_after_ms: expect.any(Number) },
        },
      });
      await leaveLock(root, "", 60_000);
      await expect(acquireLock(root, ID, 60, "writer", false, true, 0)).rejects.toMatchObject({ code: "stale_lock_requires_override" });
      await (await acquireLock(root, ID, 60, "writer", false, false, 0))();
    });
  });

  it("is not removed when it turns up only in the check before the removal", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const expired = JSON.stringify({ id: ID, pid: 1, owner: "gone", created_at: "2026-01-01T00:00:00.000Z", ttl_seconds: 1 });
      const lockPath = await leaveLock(root, "");
      const readFile = fs.readFile.bind(fs);
      let reads = 0;
      vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
        if (targetsLockPath(args[0], lockPath) && ++reads === 1) return expired;
        return readFile(...args);
      }) as typeof fs.readFile);
      await expect(acquireLock(root, ID, 60, "writer", false, false, 0)).rejects.toMatchObject({ context: { reason: "lock_info_invalid_json" } });
      expect(reads).toBe(2);
      expect(await fs.readdir(path.dirname(lockPath))).toEqual([path.basename(lockPath)]);
    });
  });

  it("is read again when it is gone before its age is known", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const lockPath = await leaveLock(root, "", 60_000);
      const readFile = fs.readFile.bind(fs);
      vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
        const content = await readFile(...args);
        if (targetsLockPath(args[0], lockPath) && content === "") await fs.rm(lockPath);
        return content;
      }) as typeof fs.readFile);
      await (await acquireLock(root, ID, 60, "writer", false, true, 5_000))();
    });
  });
});

describe("a lock Windows is still removing (pm-rv1syq)", () => {
  /** Refuse to create, inspect and read the lock as long as its removal lasts; counts the attempts to create it. */
  function keepDeletePending(lockPath: string, code: string, attempts: number): () => number {
    let creates = 0;
    const refuse = (): never => { throw Object.assign(new Error("delete pending"), { code }); };
    const pending = (target: unknown): boolean => targetsLockPath(target, lockPath) && creates <= attempts;
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation((async (...args: Parameters<typeof fs.open>) => {
      if (targetsLockPath(args[0], lockPath)) {
        creates += 1;
        if (creates <= attempts) refuse();
      }
      return open(...args);
    }) as typeof fs.open);
    const lstat = fs.lstat.bind(fs);
    vi.spyOn(fs, "lstat").mockImplementation((async (...args: Parameters<typeof fs.lstat>) => (pending(args[0]) ? refuse() : lstat(...args))) as typeof fs.lstat);
    const readFile = fs.readFile.bind(fs);
    vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => (pending(args[0]) ? refuse() : readFile(...args))) as typeof fs.readFile);
    return () => creates;
  }

  it.each(["EPERM", "EACCES", "EBUSY"])("is waited for with growing pauses while the read ends in %s", async (code) => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const lockPath = getLockPath(root, ID);
      await fs.mkdir(path.dirname(lockPath), { recursive: true });
      Object.defineProperty(process, "platform", { value: "win32" });
      const creates = keepDeletePending(lockPath, code, 3);
      const started = performance.now();
      await (await acquireLock(root, ID, 60, "writer", false, true, 5_000))();
      expect(creates()).toBe(4);
      // Three pauses, each with its jitter: no attempt follows the one before at once.
      expect(performance.now() - started).toBeGreaterThan(50);
    });
  });

  it("refuses as a conflict when the removal does not end within the wait", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const lockPath = await leaveLock(root, "{}");
      Object.defineProperty(process, "platform", { value: "win32" });
      keepDeletePending(lockPath, "EPERM", 1_000);
      await expect(acquireLock(root, ID, 60, "writer", false, true, 100)).rejects.toMatchObject({ code: "lock_conflict", context: { reason: "lock_info_delete_pending" } });
    });
  });

  it.each(["EACCES", "EIO"])("is taken with force when only its content is denied (%s) and it is older than a lease", async (code) => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const lockPath = await leaveLock(root, "{}", 70_000);
      Object.defineProperty(process, "platform", { value: "win32" });
      const readFile = fs.readFile.bind(fs);
      let denied = 0;
      vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
        // The lock the writer stores after the removal can be read.
        if (targetsLockPath(args[0], lockPath) && ++denied <= 4) throw Object.assign(new Error("denied"), { code });
        return readFile(...args);
      }) as typeof fs.readFile);
      await expect(acquireLock(root, ID, 60, "writer", false, false, 0)).rejects.toMatchObject({ code: "lock_conflict" });
      denied = 2;
      await (await acquireLock(root, ID, 60, "writer", true, true, 0))();
    });
  });

  it("does not count as a change of owner when it cannot be read now and then, so the wait ends", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const holder = await acquireLockLease(root, ID, 60, "holder");
      const lockPath = getLockPath(root, ID);
      const readFile = fs.readFile.bind(fs);
      let reads = 0;
      const spy = vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
        if (targetsLockPath(args[0], lockPath) && ++reads % 2 === 0) throw Object.assign(new Error("busy"), { code: "EIO" });
        return readFile(...args);
      }) as typeof fs.readFile);
      await expect(acquireLockLease(root, ID, 60, "waiter", false, false, 300, { waitPolicy: "progress", maxWaitMs: 5_000 })).rejects.toMatchObject({ code: "lock_conflict", context: { recovery: { owner_handoffs: 0 } } });
      expect(reads).toBeGreaterThan(2);
      spy.mockRestore();
      await holder.release();
    });
  });

  it("counts as a change of owner when it is new, so a wait that follows progress goes on", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const holder = await acquireLockLease(root, ID, 60, "holder");
      const lockPath = getLockPath(root, ID);
      const successor = (async () => {
        await sleep(900);
        await fs.writeFile(lockPath, "");
        await sleep(1_100);
        await fs.rm(lockPath);
      })();
      const lease = await acquireLockLease(root, ID, 60, "waiter", false, false, 1_500, { waitPolicy: "progress" });
      await successor;
      await lease.release();
      await holder.release().catch(() => undefined);
    });
  });

  it("is held on other systems too when it cannot be read, whatever its age, unless it is forced", async () => {
    await withTempDir("pm-lock-transition-", async (root) => {
      const lockPath = await leaveLock(root, "{}", 50_000);
      Object.defineProperty(process, "platform", { value: "linux" });
      const readFile = fs.readFile.bind(fs);
      vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
        if (targetsLockPath(args[0], lockPath)) throw Object.assign(new Error("denied"), { code: "EACCES" });
        return readFile(...args);
      }) as typeof fs.readFile);
      // It can belong to a running writer of another user, so force does not take it.
      await expect(acquireLock(root, ID, 60, "writer", true, false, 0)).rejects.toMatchObject({ code: "lock_conflict", context: { reason: "lock_info_read_failed" } });
      // The clock of the storage can be ahead, which proves no lease over.
      await leaveLock(root, "{}", -90_000);
      await expect(acquireLock(root, ID, 60, "writer", true, false, 0)).rejects.toMatchObject({ code: "lock_conflict" });
      await leaveLock(root, "{}", 70_000);
      // Nothing says how long the lease of its owner lasts.
      await expect(acquireLock(root, ID, 60, "writer", false, false, 0)).rejects.toMatchObject({ code: "lock_conflict", context: { required: expect.stringContaining(`remove ${path.relative(process.cwd(), getLockPath(root, ID))}.`) } });
      await (await acquireLock(root, ID, 60, "writer", true, true, 0))();
    });
  });
});
