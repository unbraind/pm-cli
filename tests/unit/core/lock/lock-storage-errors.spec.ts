/** A lock step the storage refuses names that file error instead of a writer nobody can find (GH-1900). */
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runLockGc } from "../../../../src/core/lock/lock-gc.js";
import { _testOnly, acquireLock, acquireLockLease, acquireStaleCleanupGate, isLockUnavailable } from "../../../../src/core/lock/lock.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { resolveTelemetryErrorCategory } from "../../../../src/core/shared/constants.js";
import { withTempDir } from "../../../helpers/temp.js";

afterEach(() => { vi.restoreAllMocks(); });

const fileError = (code: string, message = `${code}: refused`): NodeJS.ErrnoException => Object.assign(new Error(message), { code });

/** Make the next matching calls of one file operation fail, and count them. */
function refuse(operation: "mkdir" | "rename" | "writeFile" | "lstat", matches: (target: string) => boolean, error: () => unknown): () => number {
  const real = fs[operation].bind(fs) as (...args: unknown[]) => Promise<unknown>;
  let refused = 0;
  vi.spyOn(fs, operation).mockImplementation((async (...args: unknown[]) => {
    if (!matches(String(args[0]))) return real(...args);
    refused += 1;
    throw error();
  }) as never);
  return () => refused;
}

const isGate = (target: string): boolean => target.endsWith(".lock.stale-cleanup");

describe("storage errors of the lock folder", () => {
  it.each([
    ["EACCES", "writable for the user"],
    ["EPERM", "writable for the user"],
    ["EROFS", "Mount the storage"],
    ["ENOSPC", "Free space"],
    ["EDQUOT", "Free space"],
    ["EIO", "Check the storage"],
    ["ERR_ACCESS_DENIED", "--allow-fs-write"],
    // Windows denies access to an entry it is still deleting, and the folder of this test is writable.
  ].filter(([code]) => process.platform !== "win32" || (code !== "EACCES" && code !== "EPERM")))("refuses at once with %s, its remedy and the original error", async (code, remedy) => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      const cause = fileError(code);
      const tries = refuse("mkdir", isGate, () => cause);
      const refusal = await acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 5_000).catch((error: unknown) => error) as PmCliError;
      expect(refusal.cause).toBe(cause);
      expect(refusal).toMatchObject({ code: "lock_storage_failed", exitCode: 1, message: `Failed to acquire lock for pm-a: ${code}: refused`, context: { item_id: "pm-a", details: { lock_path: "locks/pm-a.lock", error_code: code }, required: expect.stringContaining(remedy) } });
      // Nothing waited: one step, one answer.
      expect(tries()).toBe(1);
      expect(isLockUnavailable(refusal)).toBe(true);
    });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("names a locks folder that really is not writable, by its tracker path", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      const locks = path.join(pmRoot, "locks");
      await fs.mkdir(locks, { mode: 0o555 });
      const refusal = await acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 5_000).catch((error: unknown) => error) as PmCliError;
      await fs.chmod(locks, 0o755);
      expect(refusal).toMatchObject({ code: "lock_storage_failed", cause: { code: "EACCES", path: path.join(locks, "pm-a.lock.stale-cleanup") } });
      expect(refusal.message).toContain(path.join(locks, "pm-a.lock.stale-cleanup"));
      expect(await fs.readdir(locks)).toEqual([]);
    });
  });

  it("keeps the gate of a peer that replaced this one while its failed owner write is cleaned up", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      const gate = path.join(pmRoot, "pm-a.lock.stale-cleanup");
      const failedWrites = refuse("writeFile", (target) => target.startsWith(gate), () => fileError("ENOSPC"));
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let looks = 0;
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        // After the failed write, the first look still finds this gate, and the second one belongs to its removal.
        if (args[0] === gate && failedWrites() === 1 && ++looks === 2) {
          await fs.rename(gate, `${gate}.ours`);
          await fs.mkdir(gate);
        }
        return realLstat(...args);
      }) as never);
      await expect(_testOnly.tryCreateStaleCleanupGate(gate, undefined)).rejects.toMatchObject({ code: "ENOSPC" });
      expect(looks).toBeGreaterThanOrEqual(2);
      expect((await fs.readdir(pmRoot)).sort()).toEqual(["pm-a.lock.stale-cleanup", "pm-a.lock.stale-cleanup.ours"]);
    });
  });

  it("names the failed write of a gate it can no longer identify, removes nothing, and waits when the gate is gone", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      const locks = path.join(pmRoot, "locks");
      const gate = path.join(locks, "pm-a.lock.stale-cleanup");
      await fs.mkdir(locks);
      // An expired lock is there too, which must not turn the storage error into its owner's.
      await fs.writeFile(path.join(locks, "pm-a.lock"), JSON.stringify({ id: "pm-a", pid: spawnSync(process.execPath, ["-e", ""]).pid, owner: "gone", created_at: "2026-01-01T00:00:00.000Z", ttl_seconds: 1 }));
      // A denied step beside an existing lock looks like contention. On Windows it may be, so another error stands in.
      const write = process.platform === "win32" ? "ENOSPC" : "EACCES";
      for (const [lookup, outcome] of [["EIO", { code: "lock_storage_failed", cause: { code: write } }], ["ENOENT", { code: "lock_conflict" }]] as const) {
        const failedWrites = refuse("writeFile", (target) => target.includes(path.basename(gate)), () => fileError(write));
        refuse("lstat", (target) => target.endsWith(path.basename(gate)) && failedWrites() > 0, () => fileError(lookup));
        await expect(acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 0)).rejects.toMatchObject(outcome);
        vi.restoreAllMocks();
        expect(await fs.readdir(gate)).toEqual([]);
        await fs.rmdir(gate);
      }
    });
  });

  it("names the error of its own gate on Windows too, where the removed gate looks like one still being deleted", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      const gate = path.join(pmRoot, "pm-a.lock.stale-cleanup");
      const { platform } = process;
      refuse("writeFile", (target) => target.startsWith(gate), () => {
        Object.defineProperty(process, "platform", { value: "win32" });
        return fileError("EPERM");
      });
      try {
        await expect(_testOnly.tryCreateStaleCleanupGate(gate, undefined)).rejects.toMatchObject({ code: "EPERM" });
        expect(await fs.readdir(pmRoot)).toEqual([]);
        // The lock file is missing too, which must not turn the proven error into a peer's lock again.
        Object.defineProperty(process, "platform", { value: platform });
        vi.restoreAllMocks();
        const tries = refuse("writeFile", (target) => target.includes("pm-b.lock.stale-cleanup"), () => {
          Object.defineProperty(process, "platform", { value: "win32" });
          return fileError("EPERM");
        });
        await expect(acquireLock(pmRoot, "pm-b", 60, "writer", false, true, 5_000)).rejects.toMatchObject({ code: "lock_storage_failed", cause: { code: "EPERM" } });
        expect(tries()).toBe(1);
      } finally { Object.defineProperty(process, "platform", { value: platform }); }
    });
  });

  it("takes a gate that vanished before its owner was written for a peer's, and leaves what replaced it", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      const gate = path.join(pmRoot, "pm-a.lock.stale-cleanup");
      // A peer reclaimed the slow gate and made its own, which may even have the same inode.
      refuse("writeFile", (target) => target.startsWith(gate), () => fileError("ENOENT"));
      expect(await _testOnly.tryCreateStaleCleanupGate(gate, undefined)).toBeNull();
      expect(await fs.readdir(pmRoot)).toEqual([path.basename(gate)]);
    });
  });

  it("still reports a conflict for a lock or a gate a peer holds", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      const release = await acquireLock(pmRoot, "pm-a", 60, "peer");
      await expect(acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 0)).rejects.toMatchObject({ code: "lock_conflict" });
      await release();
      const releaseGate = (await acquireStaleCleanupGate(path.join(pmRoot, "locks", "pm-a.lock"), "pm-a"))!;
      const conflict = await acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 0).catch((error: unknown) => error);
      expect(conflict).toMatchObject({ code: "lock_conflict" });
      expect(isLockUnavailable(conflict)).toBe(true);
      await releaseGate();
      await (await acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 0))();
    });
  });

  it("names the error that keeps the gate of a dead owner in place", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      // Every host can prove that an exited process no longer holds an old gate.
      const gate = path.join(pmRoot, "locks", "pm-a.lock.stale-cleanup");
      await fs.mkdir(gate, { recursive: true });
      await fs.writeFile(path.join(gate, "owner.json"), JSON.stringify({ pid: spawnSync(process.execPath, ["-e", ""]).pid, token: "gone" }));
      await fs.utimes(gate, new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
      for (const [operation, matches] of [["mkdir", (target: string) => target.endsWith("recoveries")], ["rename", isGate]] as const) {
        refuse(operation, matches, () => fileError("EROFS"));
        await expect(acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 5_000)).rejects.toMatchObject({ code: "lock_storage_failed", cause: { code: "EROFS" } });
        vi.restoreAllMocks();
      }
      // A competing recovery leaves nothing to report.
      refuse("rename", isGate, () => fileError("ENOTEMPTY"));
      await expect(acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 0)).rejects.toMatchObject({ code: "lock_conflict" });
      vi.restoreAllMocks();
      await (await acquireLock(pmRoot, "pm-a", 60, "writer", false, true, 0))();
    });
  });

  it("refuses a commit whose fence the storage stops, and never fails a finished one on release", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      const lease = await acquireLockLease(pmRoot, "pm-a", 60, "writer");
      const commit = vi.fn(async () => "stored");
      refuse("mkdir", isGate, () => fileError("ENOSPC"));
      await expect(lease.fence(commit)).rejects.toMatchObject({ code: "lock_storage_failed", message: "Lock for pm-a could not be verified before commit: ENOSPC: refused. Nothing was written.", cause: { code: "ENOSPC" } });
      expect(commit).not.toHaveBeenCalled();
      await expect(lease.release()).resolves.toBeUndefined();
      vi.restoreAllMocks();
      await expect(lease.fence(commit)).resolves.toBe("stored");
      await lease.release();
    });
  });

  it("keeps a lock that garbage collection cannot remove, and says so", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      await fs.mkdir(path.join(pmRoot, "locks"));
      await fs.writeFile(path.join(pmRoot, "locks", "pm-a.lock"), JSON.stringify({ id: "pm-a", pid: 1, owner: "gone", created_at: "2026-01-01T00:00:00.000Z", ttl_seconds: 1 }));
      refuse("mkdir", isGate, () => fileError("EROFS"));
      expect(await runLockGc(pmRoot, {})).toMatchObject({ removed: [], warnings: ["lock_remove_failed:pm-a.lock"] });
    });
  });

  it("takes an entry that Windows is still deleting for a peer, and nothing else that it denies", async () => {
    await withTempDir("pm-lock-storage-", async (directory) => {
      const gate = path.join(directory, "pm-a.lock.stale-cleanup");
      for (const code of ["EPERM", "EACCES", "EBUSY"]) {
        expect(await _testOnly.isGateContention(fileError(code), gate, "win32")).toBe(true);
        expect(await _testOnly.isGateContention(fileError(code), gate, "linux")).toBe(false);
        expect(await _testOnly.isGateContention(fileError(code), path.join(directory, "missing", "gate"), "win32")).toBe(false);
      }
      for (const code of ["EEXIST", "ENOENT", "ENOTEMPTY"]) expect(await _testOnly.isGateContention(fileError(code), gate, "linux")).toBe(true);
      expect(await _testOnly.isGateContention(fileError("EIO"), gate, "win32")).toBe(false);
      // Elsewhere a denied step says the same about a gate that exists: the folder is not writable.
      await fs.mkdir(gate);
      expect(await _testOnly.isGateContention(fileError("EACCES"), gate, "linux")).toBe(false);
    });
  });

  it("keeps the message of an error that is no file error, and counts the refusal as a runtime problem", async () => {
    await withTempDir("pm-lock-storage-", async (pmRoot) => {
      for (const cause of [new Error("lost"), "lost"]) {
        refuse("mkdir", isGate, () => cause);
        const refusal = await acquireLock(pmRoot, "pm-a", 60, "writer").catch((error: unknown) => error) as PmCliError;
        expect(refusal).toMatchObject({ message: "Failed to acquire lock for pm-a: lost", cause });
        expect(refusal.code).toBeUndefined();
        expect(isLockUnavailable(refusal)).toBe(false);
        expect(isLockUnavailable(cause)).toBe(false);
        vi.restoreAllMocks();
      }
      expect(resolveTelemetryErrorCategory("lock_storage_failed")).toBe("runtime");
    });
  });
});
