import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LOCK_PATH_UNSAFE_CODE,
  assertLockEntryNotSymlink,
  bindConfinedLockDirectory,
  inspectConfinedLockDirectory,
  lockDirectoryOpenFlags,
  verifyConfinedLockCreation,
  type ConfinedLockDirectory,
} from "../../../../src/core/lock/lock-confinement.js";
import { runLockGc, scanLockHealth } from "../../../../src/core/lock/lock-gc.js";
import { acquireLock, acquireLockLease } from "../../../../src/core/lock/lock.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { getLockPath } from "../../../../src/core/store/paths.js";
import { withTempDir } from "../../../helpers/temp.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const symlinkSupported = process.platform !== "win32";

async function makeTracker(tempDir: string): Promise<{ pmRoot: string; outside: string }> {
  const pmRoot = path.join(tempDir, "tracker");
  const outside = path.join(tempDir, "outside");
  await fs.mkdir(pmRoot, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  return { pmRoot, outside };
}

async function captureRefusal(run: () => Promise<unknown>): Promise<PmCliError> {
  try {
    await run();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(PmCliError);
    return error as PmCliError;
  }
  throw new Error("expected a lock_path_unsafe refusal");
}

/** Run `swap` right before the exclusive create of `entry`, whatever path reaches it. */
function swapBeforeExclusiveOpen(entry: string, swap: () => Promise<void>): void {
  swapAroundExclusiveOpen(entry, { before: swap });
}

/** Run `before` right before and `after` right after the exclusive create of `entry`. */
function swapAroundExclusiveOpen(
  entry: string,
  hooks: { before: () => Promise<void>; after?: () => Promise<void> },
): void {
  const realOpen = fs.open.bind(fs);
  let fired = false;
  vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    if (fired || args[1] !== "wx" || path.basename(String(args[0])) !== entry) return realOpen(...args);
    fired = true;
    await hooks.before();
    const handle = await realOpen(...args);
    await hooks.after?.();
    return handle;
  });
}

/**
 * Make procfs unable to show a held descriptor, so lock directories stay
 * unbound and use pathname re-verification, as on hosts without procfs.
 */
function withoutDescriptorBinding(): void {
  const realStat = fs.stat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
  vi.spyOn(fs, "stat").mockImplementation((async (...args: unknown[]) => {
    if (String(args[0]).startsWith("/proc/self/fd/")) {
      throw Object.assign(new Error("procfs unavailable"), { code: "ENOENT" });
    }
    return realStat(...args);
  }) as unknown as typeof fs.stat);
}

// The regular-file case needs no symlink, so it runs on every platform.
describe("tracker lock directory type (pm-gh1647)", () => {
  it("refuses when the lock directory is a regular file instead of waiting or wrapping the error", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.writeFile(path.join(pmRoot, "locks"), "not a directory");

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro", false, true, 0));

      expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_not_directory" });
    });
  });
});

describe.skipIf(!symlinkSupported)("tracker lock confinement (pm-gh1647)", () => {
  it.each([
    ["acquireLock", (pmRoot: string) => acquireLock(pmRoot, "probe", 30, "repro")],
    ["acquireLockLease", (pmRoot: string) => acquireLockLease(pmRoot, "probe", 30, "repro")],
  ])("%s refuses a pre-existing symlinked locks directory and writes nothing outside the tracker", async (_name, acquire) => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      await fs.symlink(outside, path.join(pmRoot, "locks"), "dir");

      const error = await captureRefusal(() => acquire(pmRoot));

      expect(error.exitCode).toBe(EXIT_CODE.CONFLICT);
      expect(error.context).toMatchObject({
        code: LOCK_PATH_UNSAFE_CODE,
        item_id: "probe",
        reason: "lock_directory_symlink",
        lock_component: "locks",
      });
      expect(error.message).toContain("Refused to acquire lock probe");
      expect(await fs.readdir(outside)).toEqual([]);
    });
  });

  it("refuses a symlinked lock entry instead of treating it as a peer's lock", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const target = path.join(outside, "foreign.lock");
      await fs.writeFile(target, "{}\n");
      await fs.symlink(target, getLockPath(pmRoot, "probe"));

      const error = await captureRefusal(() => acquireLockLease(pmRoot, "probe", 30, "repro", false, true, 0));

      expect(error.context).toMatchObject({
        code: LOCK_PATH_UNSAFE_CODE,
        reason: "lock_entry_symlink",
        lock_component: "locks/probe.lock",
        required: expect.stringContaining("Remove the symlinked lock entry locks/probe.lock") as unknown as string,
      });
      expect(await fs.readFile(target, "utf8")).toBe("{}\n");
    });
  });

  it.skipIf(process.platform !== "linux")(
    "creates through the bound directory when locks/ is swapped just before the exclusive open, so nothing lands outside (GH-1652)",
    async () => {
      await withTempDir("pm-lock-confine-", async (tempDir) => {
        const { pmRoot, outside } = await makeTracker(tempDir);
        const locksDir = path.join(pmRoot, "locks");
        await fs.mkdir(locksDir);
        const displaced = path.join(pmRoot, "locks.orig");
        swapBeforeExclusiveOpen("probe.lock", async () => {
          await fs.rename(locksDir, displaced);
          await fs.symlink(outside, locksDir, "dir");
        });

        const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

        expect(error.context).toMatchObject({
          code: LOCK_PATH_UNSAFE_CODE,
          reason: "lock_directory_replaced",
          lock_component: "locks",
          residue_path: path.join(await fs.realpath(displaced), "probe.lock"),
          required: expect.stringContaining("pm never deletes it") as unknown as string,
        });
        // The create resolved through the held descriptor: the swap target
        // stays empty, and the refusal names the entry in the displaced
        // directory by the identity it was created with.
        expect(await fs.readdir(outside)).toEqual([]);
        const residue = await fs.lstat(path.join(displaced, "probe.lock"), { bigint: true });
        expect(error.context).toMatchObject({ residue_dev: residue.dev.toString(), residue_ino: residue.ino.toString() });
      });
    },
  );

  it("refuses a late swap without a descriptor binding and names the residue the swap redirected outside (GH-1652)", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      withoutDescriptorBinding();
      swapBeforeExclusiveOpen("probe.lock", async () => {
        await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
        await fs.symlink(outside, locksDir, "dir");
      });

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      const residuePath = path.join(await fs.realpath(outside), "probe.lock");
      const residue = await fs.lstat(residuePath, { bigint: true });
      expect(error.context).toMatchObject({
        code: LOCK_PATH_UNSAFE_CODE,
        reason: "lock_directory_replaced",
        lock_component: "locks",
        residue_path: residuePath,
        residue_dev: residue.dev.toString(),
        residue_ino: residue.ino.toString(),
      });
      // pm never deletes the residue: Node has no conditional unlink.
      expect(await fs.readdir(outside)).toEqual(["probe.lock"]);
      const confinedEntries = await fs.readdir(path.join(pmRoot, "locks.orig"));
      expect(confinedEntries.filter((entry) => entry.endsWith(".lock"))).toEqual([]);
    });
  });

  it("never unlinks or names a peer's lock at the confined path when a swapped-back acquisition refuses", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const lockPath = getLockPath(pmRoot, "probe");
      const peerLock = '{"owner":"peer"}\n';
      withoutDescriptorBinding();
      swapAroundExclusiveOpen("probe.lock", {
        before: async () => {
          await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
          await fs.symlink(outside, locksDir, "dir");
        },
        after: async () => {
          await fs.unlink(locksDir);
          await fs.rename(path.join(pmRoot, "locks.orig"), locksDir);
          await fs.writeFile(lockPath, peerLock, { flag: "wx" });
        },
      });

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      // The confined entry is the peer's inode, so it is not reported as residue.
      expect(error.context).not.toHaveProperty("residue_path");
      expect(error.context).toHaveProperty("residue_ino");
      expect(await fs.readFile(lockPath, "utf8")).toBe(peerLock);
      expect(await fs.readdir(outside)).toEqual(["probe.lock"]);
    });
  });

  it("refuses a creation whose inode was hard-linked into the confined path after landing outside", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const lockPath = getLockPath(pmRoot, "probe");
      withoutDescriptorBinding();
      swapAroundExclusiveOpen("probe.lock", {
        before: async () => {
          await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
          await fs.symlink(outside, locksDir, "dir");
        },
        after: async () => {
          await fs.unlink(locksDir);
          await fs.rename(path.join(pmRoot, "locks.orig"), locksDir);
          // Same inode, same directory identity: only the link count tells.
          await fs.link(path.join(outside, "probe.lock"), lockPath);
        },
      });

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      expect(await fs.readdir(outside)).toEqual(["probe.lock"]);
    });
  });

  it.skipIf(process.platform !== "linux")(
    "returns a lease when a swap is undone before verification, since the bound create is the confined entry",
    async () => {
      await withTempDir("pm-lock-confine-", async (tempDir) => {
        const { pmRoot, outside } = await makeTracker(tempDir);
        const locksDir = path.join(pmRoot, "locks");
        await fs.mkdir(locksDir);
        swapAroundExclusiveOpen("probe.lock", {
          before: async () => {
            await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
            await fs.symlink(outside, locksDir, "dir");
          },
          after: async () => {
            await fs.unlink(locksDir);
            await fs.rename(path.join(pmRoot, "locks.orig"), locksDir);
          },
        });

        const release = await acquireLock(pmRoot, "probe", 30, "repro");

        expect(await fs.readdir(outside)).toEqual([]);
        expect(await fs.readdir(locksDir)).toContain("probe.lock");
        await release();
        expect(await fs.readdir(locksDir)).not.toContain("probe.lock");
      });
    },
  );

  it.each(["bound", "unbound"] as const)(
    "the stale-lock reclaim refuses a locks directory replaced after the attempt began and removes nothing (%s)",
    async (mode) => {
      if (mode === "bound" && process.platform !== "linux") return;
      await withTempDir("pm-lock-confine-", async (tempDir) => {
        const { pmRoot, outside } = await makeTracker(tempDir);
        const locksDir = path.join(pmRoot, "locks");
        await fs.mkdir(locksDir);
        const stale = `${JSON.stringify({ id: "probe", pid: 1, owner: "old", created_at: "2000-01-01T00:00:00.000Z", ttl_seconds: 1 })}\n`;
        await fs.writeFile(getLockPath(pmRoot, "probe"), stale);
        await fs.writeFile(path.join(outside, "probe.lock"), stale);
        if (mode === "unbound") withoutDescriptorBinding();
        const realReadFile = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
        let swapped = false;
        vi.spyOn(fs, "readFile").mockImplementation((async (...args: unknown[]) => {
          const content = await realReadFile(...args);
          if (!swapped && path.basename(String(args[0])) === "probe.lock") {
            swapped = true;
            await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
            await fs.symlink(outside, locksDir, "dir");
          }
          return content;
        }) as unknown as typeof fs.readFile);

        const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro", true, false, 0));

        expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_replaced" });
        expect(await fs.readdir(outside)).toEqual(["probe.lock"]);
        expect(await fs.readFile(path.join(pmRoot, "locks.orig", "probe.lock"), "utf8")).toBe(stale);
      });
    },
  );

  it("acquires and releases normally through a real locks directory under a symlinked tracker root", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const linkedRoot = path.join(tempDir, "tracker-link");
      await fs.symlink(pmRoot, linkedRoot, "dir");

      const lease = await acquireLockLease(linkedRoot, "probe", 30, "repro");
      expect(await fs.readdir(path.join(pmRoot, "locks"))).toContain("probe.lock");
      await expect(lease.fence(async () => "committed")).resolves.toBe("committed");
      await lease.release();
      expect(await fs.readdir(path.join(pmRoot, "locks"))).not.toContain("probe.lock");
    });
  });

  it("pm gc --scope locks refuses to sweep through a symlinked locks directory", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      await fs.writeFile(path.join(outside, "victim.lock"), "{ not json");
      await fs.symlink(outside, path.join(pmRoot, "locks"), "dir");

      const error = await captureRefusal(() => runLockGc(pmRoot, { dryRun: false }));

      expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_symlink" });
      expect(await fs.readdir(outside)).toEqual(["victim.lock"]);
    });
  });

  it("the pm health locks scan refuses a symlinked locks directory instead of classifying what it points at", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      await fs.writeFile(path.join(outside, "victim.lock"), JSON.stringify({ id: "victim", owner: "x", created_at: "2000-01-01T00:00:00.000Z", ttl_seconds: 1 }));
      await fs.symlink(outside, path.join(pmRoot, "locks"), "dir");
      const error = await captureRefusal(() => scanLockHealth(pmRoot));
      expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_symlink" });
    });
  });

  it("the pm health locks scan re-verifies an unbound directory before each read", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      await fs.writeFile(path.join(locksDir, "a.lock"), "{}");
      withoutDescriptorBinding();
      const realReaddir = fs.readdir.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(fs, "readdir").mockImplementationOnce((async (...args: unknown[]) => {
        const entries = await realReaddir(...args);
        await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
        await fs.symlink(outside, locksDir, "dir");
        return entries;
      }) as unknown as typeof fs.readdir);
      const error = await captureRefusal(() => scanLockHealth(pmRoot));
      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
    });
  });

  it.each(["bound", "unbound"] as const)(
    "pm gc --scope locks never reads or removes outside the tracker when locks/ is swapped between readdir and removal (%s)",
    async (mode) => {
      if (mode === "bound" && process.platform !== "linux") return;
      await withTempDir("pm-lock-confine-", async (tempDir) => {
        const { pmRoot, outside } = await makeTracker(tempDir);
        const locksDir = path.join(pmRoot, "locks");
        await fs.mkdir(locksDir);
        const stale = JSON.stringify({ id: "victim", owner: "old", created_at: "2000-01-01T00:00:00.000Z", ttl_seconds: 1 });
        await fs.writeFile(path.join(locksDir, "victim.lock"), stale);
        await fs.writeFile(path.join(outside, "victim.lock"), stale);
        if (mode === "unbound") withoutDescriptorBinding();
        const realReadFile = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
        const reads: string[] = [];
        vi.spyOn(fs, "readFile").mockImplementation((async (...args: unknown[]) => {
          reads.push(String(args[0]));
          return realReadFile(...args);
        }) as unknown as typeof fs.readFile);
        let swapped = false;
        const swap = async (): Promise<string[]> => {
          if (!swapped) {
            swapped = true;
            await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
            await fs.symlink(outside, locksDir, "dir");
          }
          return [];
        };

        // The read hook runs after readdir and before the entry is read.
        const error = await captureRefusal(() => runLockGc(pmRoot, { dryRun: false, hooks: { onRead: swap } }));

        expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_replaced" });
        expect(await fs.readdir(outside)).toEqual(["victim.lock"]);
        expect(await fs.readFile(path.join(pmRoot, "locks.orig", "victim.lock"), "utf8")).toBe(stale);
        const outsideReal = await fs.realpath(outside);
        expect(reads.filter((read) => read.startsWith(outside) || read.startsWith(outsideReal))).toEqual([]);
      });
    },
  );
});

describe("lock confinement primitives", () => {
  it("refuses a lock path that resolves outside the tracker root", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const error = await captureRefusal(() =>
        inspectConfinedLockDirectory(pmRoot, path.join(tempDir, "elsewhere", "x.lock"), "x"),
      );
      expect(error.context).toMatchObject({
        code: LOCK_PATH_UNSAFE_CODE,
        reason: "lock_path_outside_tracker",
        lock_component: "../elsewhere",
      });
    });
  });

  it("refuses the parent directory itself but confines a first segment that merely starts with two dots", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const parentError = await captureRefusal(() => inspectConfinedLockDirectory(pmRoot, path.join(tempDir, "x.lock"), "x"));
      expect(parentError.context).toMatchObject({ reason: "lock_path_outside_tracker", lock_component: ".." });
      const dotted = path.join(pmRoot, "..cache");
      await fs.mkdir(dotted);
      const stats = await fs.stat(dotted, { bigint: true });
      await expect(inspectConfinedLockDirectory(pmRoot, path.join(dotted, "x.lock"), "x")).resolves.toEqual({
        dev: stats.dev,
        ino: stats.ino,
      });
    });
  });

  it("returns the tracker root identity for a lock placed directly in the root", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const rootStats = await fs.stat(pmRoot, { bigint: true });
      await expect(inspectConfinedLockDirectory(pmRoot, path.join(pmRoot, "x.lock"), "x")).resolves.toEqual({
        dev: rootStats.dev,
        ino: rootStats.ino,
      });
    });
  });

  it("returns null for a missing directory only when absence is allowed", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const lockPath = getLockPath(pmRoot, "x");
      await expect(inspectConfinedLockDirectory(pmRoot, lockPath, "x")).resolves.toBeNull();
      await expect(inspectConfinedLockDirectory(pmRoot, lockPath, "x", false)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("rethrows a non-absence inspection failure unchanged", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const denied = Object.assign(new Error("denied"), { code: "EACCES" });
      vi.spyOn(fs, "lstat").mockRejectedValueOnce(denied);
      await expect(inspectConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x")).rejects.toBe(denied);
    });
  });

  it("treats a missing or regular lock entry as nothing to refuse", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const lockPath = getLockPath(pmRoot, "x");
      await expect(assertLockEntryNotSymlink(pmRoot, lockPath, "x")).resolves.toBeUndefined();
      await fs.mkdir(path.dirname(lockPath));
      await fs.writeFile(lockPath, "{}\n");
      await expect(assertLockEntryNotSymlink(pmRoot, lockPath, "x")).resolves.toBeUndefined();
    });
  });

  it("refuses a creation whose directory identity no longer matches and leaves the created entry in place", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const lockPath = getLockPath(pmRoot, "x");
      const bound = await bindConfinedLockDirectory(pmRoot, lockPath, "x", "darwin");
      const directory: ConfinedLockDirectory = { ...bound, identity: { dev: -1n, ino: -1n }, assertStillConfined: bound.assertStillConfined };
      const replaced = { ...directory, assertStillConfined: () => Promise.reject(new Error("replaced")) };
      const handle = await fs.open(lockPath, "wx");
      try {
        const error = await captureRefusal(() => verifyConfinedLockCreation({ pmRoot, lockPath, id: "x", handle, directory: replaced }));
        const created = await handle.stat({ bigint: true });
        expect(error.context).toMatchObject({
          reason: "lock_directory_replaced",
          lock_component: "locks",
          residue_path: path.join(await fs.realpath(path.join(pmRoot, "locks")), "x.lock"),
          residue_dev: created.dev.toString(),
          residue_ino: created.ino.toString(),
          required: expect.stringContaining("context.residue_dev") as unknown as string,
        });
      } finally {
        await handle.close();
      }
      expect(await fs.readdir(path.join(pmRoot, "locks"))).toEqual(["x.lock"]);
    });
  });

  it("refuses a created inode that has a second name, and names the residue only where it holds that inode", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const lockPath = getLockPath(pmRoot, "x");
      const directory = await bindConfinedLockDirectory(pmRoot, lockPath, "x");
      const handle = await fs.open(directory.entryPath("x.lock"), "wx");
      try {
        await fs.link(lockPath, path.join(outside, "x.lock"));
        const error = await captureRefusal(() => verifyConfinedLockCreation({ pmRoot, lockPath, id: "x", handle, directory }));
        expect(error.context).toMatchObject({ reason: "lock_directory_replaced", residue_path: path.join(await fs.realpath(path.join(pmRoot, "locks")), "x.lock") });
        await fs.unlink(path.join(outside, "x.lock"));
        await expect(verifyConfinedLockCreation({ pmRoot, lockPath, id: "x", handle, directory })).resolves.toBeUndefined();
      } finally {
        await handle.close();
        await directory.close();
      }
    });
  });

  it("omits the residue path when no candidate holds the created inode", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const lockPath = getLockPath(pmRoot, "x");
      const directory = await bindConfinedLockDirectory(pmRoot, lockPath, "x");
      const handle = await fs.open(directory.entryPath("x.lock"), "wx");
      try {
        await fs.unlink(lockPath);
        const error = await captureRefusal(() => verifyConfinedLockCreation({ pmRoot, lockPath, id: "x", handle, directory }));
        expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
        expect(error.context).not.toHaveProperty("residue_path");
        expect(error.context).toHaveProperty("residue_dev");
      } finally {
        await handle.close();
        await directory.close();
      }
    });
  });

  it("compares directory identities exactly beyond Number precision", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const lockPath = getLockPath(pmRoot, "x");
      const observedIno = 2n ** 53n;
      const expectedIno = 2n ** 53n + 1n;
      // As numbers these two inodes collide; a numeric comparison would accept the swap.
      expect(Number(observedIno)).toBe(Number(expectedIno));
      const realLstat = fs.lstat.bind(fs) as (target: string, options?: { bigint: true }) => Promise<unknown>;
      let reportedIno = expectedIno;
      vi.spyOn(fs, "lstat").mockImplementation((async (target: string, options?: { bigint: true }) => {
        const stats = await realLstat(target, options);
        return target === locksDir && options?.bigint === true ? Object.assign(stats as object, { ino: reportedIno }) : stats;
      }) as unknown as typeof fs.lstat);
      const directory = await bindConfinedLockDirectory(pmRoot, lockPath, "x", "darwin");
      expect(directory.identity.ino).toBe(expectedIno);
      reportedIno = observedIno;
      const error = await captureRefusal(() => directory.assertStillConfined());
      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
    });
  });

  it("refuses when the confined directory can no longer be inspected after creation", async () => {
    await withTempDir("pm-lock-confine-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const lockPath = getLockPath(pmRoot, "x");
      const directory = await bindConfinedLockDirectory(pmRoot, lockPath, "x", "darwin");
      const handle = await fs.open(lockPath, "wx");
      try {
        vi.spyOn(fs, "lstat").mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "ENOENT" }));
        const error = await captureRefusal(() => verifyConfinedLockCreation({ pmRoot, lockPath, id: "x", handle, directory }));
        expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      } finally {
        await handle.close();
      }
    });
  });
});

describe("lock directory binding (pm-jd2zim)", () => {
  it("computes descriptor open flags only when the runtime defines both directory flags", () => {
    expect(lockDirectoryOpenFlags({ O_RDONLY: 0, O_DIRECTORY: 2, O_NOFOLLOW: 4 })).toBe(6);
    expect(lockDirectoryOpenFlags({ O_RDONLY: 0, O_NOFOLLOW: 4 })).toBeNull();
    expect(lockDirectoryOpenFlags({ O_RDONLY: 0, O_DIRECTORY: 2 })).toBeNull();
  });

  it("uses the tracker path, unbound, off Linux", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const directory = await bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x", "win32");
      expect(directory).toMatchObject({ bound: false, root: locksDir, path: locksDir });
      expect(directory.entryPath("x.lock")).toBe(path.join(locksDir, "x.lock"));
      expect(directory.describe("open '/proc/self/fd/7/x.lock'")).toBe("open '/proc/self/fd/7/x.lock'");
      await expect(directory.assertStillConfined()).resolves.toBeUndefined();
      await directory.close();
    });
  });

  it.skipIf(process.platform !== "linux")("binds a descriptor on Linux and restates descriptor paths as tracker paths", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const directory = await bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x");
      try {
        expect(directory.bound).toBe(true);
        expect(directory.root).toMatch(/^\/proc\/self\/fd\/\d+$/u);
        await fs.writeFile(directory.entryPath("x.lock"), "{}\n");
        expect(await fs.readFile(path.join(locksDir, "x.lock"), "utf8")).toBe("{}\n");
        const longer = `${directory.root}9/other.lock`;
        expect(directory.describe(`open '${directory.root}/x.lock' and '${longer}' then '${directory.root}'`)).toBe(
          `open '${locksDir}/x.lock' and '${longer}' then '${locksDir}'`,
        );
      } finally {
        await directory.close();
        await directory.close();
      }
    });
  });

  it("rethrows a missing lock directory unchanged", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await expect(bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x", "linux")).rejects.toMatchObject({ code: "ENOENT" });
      await expect(bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x", "darwin")).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it.skipIf(!symlinkSupported)("names a symlinked lock directory precisely when the descriptor open refuses to follow it", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      await fs.symlink(outside, path.join(pmRoot, "locks"), "dir");
      const error = await captureRefusal(() => bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x", "linux"));
      expect(error.context).toMatchObject({ reason: "lock_directory_symlink" });
    });
  });

  it("refuses as replaced when the descriptor open saw a symlink the walk no longer finds", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      vi.spyOn(fs, "open").mockRejectedValueOnce(Object.assign(new Error("loop"), { code: "ELOOP" }));
      const error = await captureRefusal(() => bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x", "linux"));
      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
    });
  });

  it("stays unbound when the host refuses the descriptor open for another reason", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      vi.spyOn(fs, "open").mockRejectedValueOnce(Object.assign(new Error("too many files"), { code: "EMFILE" }));
      const directory = await bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x", "linux");
      expect(directory.bound).toBe(false);
    });
  });

  it.skipIf(process.platform !== "linux")("refuses and releases a descriptor that holds another directory than the walk proved", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const realOpen = fs.open.bind(fs);
      let held: Awaited<ReturnType<typeof fs.open>> | undefined;
      vi.spyOn(fs, "open").mockImplementationOnce(async (_target, flags) => {
        held = await realOpen(outside, flags);
        return held;
      });
      const error = await captureRefusal(() => bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x"));
      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      await expect(held?.stat()).rejects.toMatchObject({ code: "EBADF" });
    });
  });

  it.skipIf(process.platform !== "linux")("releases the descriptor and stays unbound when procfs cannot show it", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      withoutDescriptorBinding();
      const directory = await bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x");
      expect(directory.bound).toBe(false);
    });
  });

  it.skipIf(!symlinkSupported)("assertStillConfined refuses once the tracker path names another directory", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const directory = await bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x");
      try {
        await expect(directory.assertStillConfined()).resolves.toBeUndefined();
        await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
        await fs.symlink(outside, locksDir, "dir");
        const error = await captureRefusal(() => directory.assertStillConfined());
        expect(error.context).toMatchObject({ reason: "lock_directory_replaced", lock_component: "locks" });
        expect(error.context?.required).toBe("Restore locks as a real directory inside the tracker, then retry the same operation.");
      } finally {
        await directory.close();
      }
    });
  });
});

describe("lock sweep binding edges (pm-jd2zim)", () => {
  it.skipIf(process.platform !== "linux")("returns an empty sweep when the bound directory disappears between the walk and the binding", async () => {
    await withTempDir("pm-lock-sweep-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      vi.spyOn(fs, "open").mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "ENOENT" }));
      const result = await runLockGc(pmRoot, { dryRun: false });
      expect(result).toMatchObject({ scanned: 0, removed: [] });
    });
  });

  it.skipIf(process.platform !== "linux")("refuses the sweep when binding finds the directory replaced", async () => {
    await withTempDir("pm-lock-sweep-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      vi.spyOn(fs, "open").mockRejectedValueOnce(Object.assign(new Error("loop"), { code: "ELOOP" }));
      const error = await captureRefusal(() => runLockGc(pmRoot, { dryRun: false }));
      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
    });
  });

  it("returns an empty sweep when the directory vanishes after it was bound", async () => {
    await withTempDir("pm-lock-sweep-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      vi.spyOn(fs, "readdir").mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "ENOENT" }));
      const result = await runLockGc(pmRoot, { dryRun: false });
      expect(result).toMatchObject({ scanned: 0, removed: [], retained: [] });
    });
  });

  it("rethrows a sweep listing failure that is not absence", async () => {
    await withTempDir("pm-lock-sweep-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const denied = Object.assign(new Error("denied"), { code: "EACCES" });
      vi.spyOn(fs, "readdir").mockRejectedValueOnce(denied);
      await expect(runLockGc(pmRoot, { dryRun: false })).rejects.toBe(denied);
    });
  });

  it("keeps the native error when the lock directory is missing and may not be created", async () => {
    await withTempDir("pm-lock-sweep-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const error = await captureRefusal(() =>
        acquireLockLease(pmRoot, "x", 30, "repro", false, true, 0, { createParentDirectories: false }),
      );
      expect(error.exitCode).toBe(EXIT_CODE.GENERIC_FAILURE);
      expect(error.message).toContain("Failed to acquire lock for x: ENOENT");
      expect(error.message).toContain("access");
    });
  });
});

describe("lock entry inspection (pm-jd2zim)", () => {
  it("treats only ENOENT as absent, and Windows delete-pending codes as a wait", async () => {
    await withTempDir("pm-lock-entry-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const lockPath = getLockPath(pmRoot, "x");
      await expect(assertLockEntryNotSymlink(pmRoot, lockPath, "x")).resolves.toBeUndefined();
      for (const code of ["EPERM", "EACCES", "EBUSY"]) {
        const pending = Object.assign(new Error("delete pending"), { code });
        vi.spyOn(fs, "lstat").mockRejectedValueOnce(pending);
        await expect(assertLockEntryNotSymlink(pmRoot, lockPath, "x", lockPath, "win32")).resolves.toBeUndefined();
        vi.spyOn(fs, "lstat").mockRejectedValueOnce(pending);
        await expect(assertLockEntryNotSymlink(pmRoot, lockPath, "x", lockPath, "linux")).rejects.toBe(pending);
      }
      const io = Object.assign(new Error("io"), { code: "EIO" });
      vi.spyOn(fs, "lstat").mockRejectedValueOnce(io);
      await expect(assertLockEntryNotSymlink(pmRoot, lockPath, "x", lockPath, "win32")).rejects.toBe(io);
    });
  });

  it("refuses to wait on a lock entry it cannot inspect during contention", async () => {
    await withTempDir("pm-lock-entry-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      await fs.writeFile(getLockPath(pmRoot, "x"), "{}\n");
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let entryInspections = 0;
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        // The first lstat of the entry is the contention probe; the second is the symlink check.
        if (path.basename(String(args[0])) === "x.lock" && ++entryInspections === 2) {
          throw Object.assign(new Error("io failure"), { code: "EIO" });
        }
        return realLstat(...args);
      }) as unknown as typeof fs.lstat);
      vi.spyOn(fs, "open").mockImplementation((async () => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      }) as unknown as typeof fs.open);
      const error = await captureRefusal(() => acquireLock(pmRoot, "x", 30, "repro", false, true, 0));
      expect(error.exitCode).toBe(EXIT_CODE.GENERIC_FAILURE);
      expect(error.message).toContain("Failed to acquire lock for x: io failure");
    });
  });
});
