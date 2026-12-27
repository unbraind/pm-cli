import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LOCK_PATH_UNSAFE_CODE,
  LOCK_RESIDUE_PATH_MAX_BYTES,
  assertLockEntryNotSymlink,
  buildLockPathUnsafeError,
  bindConfinedLockDirectory,
  inspectConfinedLockDirectory,
  lockDirectoryOpenFlags,
  lockEntryReadFlags,
  verifyConfinedLockCreation,
  type ConfinedLockDirectory,
} from "../../../../src/core/lock/lock-confinement.js";
import { runLockGc, scanLockHealth } from "../../../../src/core/lock/lock-gc.js";
import { _testOnly as lockInternals, acquireLock, acquireLockLease, recordDeadLockRecovery } from "../../../../src/core/lock/lock.js";
import { formatPmCliErrorForDisplay, formatPmCliErrorForJson } from "../../../../src/cli/error-guidance.js";
import { clearActiveExtensionHooks, setActiveExtensionHooks } from "../../../../src/core/extensions/index.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { getLockPath } from "../../../../src/core/store/paths.js";
import { withTempDir } from "../../../helpers/temp.js";
import { seesOwnProc } from "../../../helpers/ownProc.js";

afterEach(() => {
  vi.restoreAllMocks();
  clearActiveExtensionHooks();
});

const symlinkSupported = process.platform !== "win32";
// Descriptor-open cases force the Linux code path, which also needs the
// runtime's O_DIRECTORY and O_NOFOLLOW (absent on Windows).
const descriptorFlagsAvailable = lockDirectoryOpenFlags(fsConstants) !== null;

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

/** The created-file residue a refusal reports in its structured diagnostics (GH-1652). */
function lockResidue(error: PmCliError): { dev?: string; ino?: string; path?: string } {
  const residue = error.context.details?.lock_residue;
  expect(residue).toBeTypeOf("object");
  return residue as { dev?: string; ino?: string; path?: string };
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
          required: expect.stringContaining("pm never deletes it") as unknown as string,
        });
        // The create resolved through the held descriptor: the swap target
        // stays empty, and the refusal names the entry in the displaced
        // directory by the identity it was created with.
        expect(await fs.readdir(outside)).toEqual([]);
        const residue = await fs.lstat(path.join(displaced, "probe.lock"), { bigint: true });
        expect(lockResidue(error)).toEqual({
          dev: residue.dev.toString(),
          ino: residue.ino.toString(),
          path: path.join(await fs.realpath(displaced), "probe.lock"),
        });
      });
    },
  );

  it("refuses a late swap without a descriptor binding and identifies the residue the swap redirected outside (GH-1652)", async () => {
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
      });
      // The residue is outside the verified directory, where pm reads
      // nothing: it is identified by device and inode alone.
      expect(lockResidue(error)).toEqual({ dev: residue.dev.toString(), ino: residue.ino.toString() });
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
      expect(lockResidue(error)).not.toHaveProperty("path");
      expect(lockResidue(error)).toHaveProperty("ino");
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
      // The entry holds the created inode, but the re-check after reading it fails.
      const replaced: ConfinedLockDirectory = { ...bound, assertStillConfined: () => Promise.reject(new Error("replaced")) };
      const handle = await fs.open(lockPath, "wx");
      try {
        const error = await captureRefusal(() => verifyConfinedLockCreation({ pmRoot, lockPath, id: "x", handle, directory: replaced }));
        const created = await handle.stat({ bigint: true });
        expect(error.context).toMatchObject({
          reason: "lock_directory_replaced",
          lock_component: "locks",
          required: expect.stringContaining("details.lock_residue") as unknown as string,
        });
        expect(lockResidue(error)).toEqual({
          dev: created.dev.toString(),
          ino: created.ino.toString(),
          path: path.join(await fs.realpath(path.join(pmRoot, "locks")), "x.lock"),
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
        expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
        expect(lockResidue(error).path).toBe(path.join(await fs.realpath(path.join(pmRoot, "locks")), "x.lock"));
        await fs.unlink(path.join(outside, "x.lock"));
        const created = await handle.stat({ bigint: true });
        await expect(verifyConfinedLockCreation({ pmRoot, lockPath, id: "x", handle, directory })).resolves.toEqual({ dev: created.dev, ino: created.ino });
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
        expect(lockResidue(error)).not.toHaveProperty("path");
        expect(lockResidue(error)).toHaveProperty("dev");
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

  it.skipIf(!symlinkSupported || !descriptorFlagsAvailable)("names a symlinked lock directory precisely when the descriptor open refuses to follow it", async () => {
    await withTempDir("pm-lock-bind-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      await fs.symlink(outside, path.join(pmRoot, "locks"), "dir");
      const error = await captureRefusal(() => bindConfinedLockDirectory(pmRoot, getLockPath(pmRoot, "x"), "x", "linux"));
      expect(error.context).toMatchObject({ reason: "lock_directory_symlink" });
    });
  });

  it.skipIf(!descriptorFlagsAvailable)("refuses as replaced when the descriptor open saw a symlink the walk no longer finds", async () => {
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

/** A guard that passes its first `passes` calls and then refuses, counting every call. */
function guardRefusingAfter(passes: number): { guard: () => Promise<void>; calls: () => number } {
  let calls = 0;
  return {
    guard: async () => {
      calls += 1;
      if (calls > passes) throw new Error("replaced");
    },
    calls: () => calls,
  };
}

const freshPeerLock = (owner: string): string =>
  `${JSON.stringify({ id: "probe", owner, pid: 999_999_999, created_at: new Date().toISOString(), ttl_seconds: 3600, token: owner })}\n`;

describe("unbound lock directories re-walk before each pathname step (pm-jd2zim)", () => {
  it.skipIf(!symlinkSupported)("refuses before the exclusive create when the directory is replaced while the cleanup gate is taken", async () => {
    await withTempDir("pm-lock-step-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      withoutDescriptorBinding();
      const realWriteFile = fs.writeFile.bind(fs) as (...args: unknown[]) => Promise<void>;
      vi.spyOn(fs, "writeFile").mockImplementation((async (...args: unknown[]) => {
        await realWriteFile(...args);
        if (String(args[0]).endsWith(path.join("probe.lock.stale-cleanup", "owner.json"))) {
          await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
          await fs.symlink(outside, locksDir, "dir");
        }
      }) as unknown as typeof fs.writeFile);

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_replaced" });
      // Nothing was created or removed through the replacement; the gate stays where it was made.
      expect(await fs.readdir(outside)).toEqual([]);
      expect(await fs.readdir(path.join(pmRoot, "locks.orig"))).toEqual(["probe.lock.stale-cleanup"]);
    });
  });

  it.skipIf(!symlinkSupported)("leaves a failed initialization's entry in place when the directory was replaced while it wrote", async () => {
    await withTempDir("pm-lock-step-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const peerLock = freshPeerLock("peer");
      await fs.writeFile(path.join(outside, "probe.lock"), peerLock);
      withoutDescriptorBinding();
      const realOpen = fs.open.bind(fs);
      vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        const handle = await realOpen(...args);
        if (args[1] === "wx" && path.basename(String(args[0])) === "probe.lock") {
          handle.writeFile = (async () => {
            await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
            await fs.symlink(outside, locksDir, "dir");
            throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
          }) as typeof handle.writeFile;
        }
        return handle;
      });

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      // The tracker path now names the peer's lock: it is not unlinked.
      expect(await fs.readFile(path.join(outside, "probe.lock"), "utf8")).toBe(peerLock);
      expect(await fs.readdir(path.join(pmRoot, "locks.orig"))).toContain("probe.lock");
      // The refusal names the file this acquisition left, not the peer's lock.
      const residue = await fs.lstat(path.join(pmRoot, "locks.orig", "probe.lock"), { bigint: true });
      expect(lockResidue(error)).toMatchObject({ dev: residue.dev.toString(), ino: residue.ino.toString() });
      expect(lockResidue(error).path).not.toBe(path.join(await fs.realpath(outside), "probe.lock"));
    });
  });

  it.skipIf(!symlinkSupported)("refuses instead of inspecting a replacement directory after a contended create", async () => {
    await withTempDir("pm-lock-step-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      await fs.writeFile(path.join(locksDir, "probe.lock"), freshPeerLock("first"));
      await fs.writeFile(path.join(outside, "probe.lock"), freshPeerLock("replacement"));
      withoutDescriptorBinding();
      const realOpen = fs.open.bind(fs);
      vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        if (args[1] !== "wx" || path.basename(String(args[0])) !== "probe.lock") return realOpen(...args);
        try {
          return await realOpen(...args);
        } finally {
          await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
          await fs.symlink(outside, locksDir, "dir");
        }
      });

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro", false, true, 0));

      // Not a lock_conflict naming the replacement's owner.
      expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_replaced" });
    });
  });

  it("guards every step of the cleanup gate and leaves the gate in place when its release is refused", async () => {
    await withTempDir("pm-lock-step-", async (tempDir) => {
      const lockPath = path.join(tempDir, "probe.lock");
      const gatePath = `${lockPath}.stale-cleanup`;
      // Creation walks before the mkdir, the identity lookup, the gate check and the owner write.
      const created = guardRefusingAfter(4);
      const release = await lockInternals.acquireStaleCleanupGate(lockPath, "probe", created.guard);
      expect(release).toBeTypeOf("function");
      // The refusal propagates, so the fenced operation cannot report success.
      await expect(release?.()).rejects.toThrow("replaced");
      expect(created.calls()).toBe(5);
      await expect(fs.readdir(gatePath)).resolves.toEqual(["owner.json"]);

      // A refusal after the gate directory was made propagates and writes nothing through it.
      await fs.rm(gatePath, { recursive: true });
      await expect(lockInternals.acquireStaleCleanupGate(lockPath, "probe", guardRefusingAfter(1).guard)).rejects.toThrow("replaced");
      await expect(fs.readdir(gatePath)).resolves.toEqual([]);
    });
  });

  it("guards the expired-gate recovery steps", async () => {
    await withTempDir("pm-lock-step-", async (tempDir) => {
      const lockPath = path.join(tempDir, "probe.lock");
      const gatePath = `${lockPath}.stale-cleanup`;
      const expire = async () => {
        const old = new Date(Date.now() - 24 * 3600 * 1000);
        await fs.utimes(gatePath, old, old);
      };
      // An expired gate whose owner is gone is retired into recoveries/.
      await fs.mkdir(gatePath);
      await fs.writeFile(path.join(gatePath, "owner.json"), `${JSON.stringify({ token: "t", pid: 999_999_999, created_at: new Date(0).toISOString() })}\n`);
      await expire();
      for (const passes of [0, 1, 2, 3, 4]) {
        await expect(lockInternals.acquireStaleCleanupGate(lockPath, "probe", guardRefusingAfter(passes + 1).guard)).rejects.toThrow("replaced");
      }
      await expect(fs.readdir(gatePath)).resolves.toEqual(["owner.json"]);
      // An expired gate without owner metadata is removed only after the guard passes.
      await fs.rm(path.join(gatePath, "owner.json"));
      await expire();
      await expect(lockInternals.acquireStaleCleanupGate(lockPath, "probe", guardRefusingAfter(3).guard)).rejects.toThrow("replaced");
      await expect(fs.readdir(gatePath)).resolves.toEqual([]);
    });
  });

  it("guards the recovery audit's directory and its write", async () => {
    await withTempDir("pm-lock-step-", async (tempDir) => {
      const lockPath = path.join(tempDir, "probe.lock");
      await expect(recordDeadLockRecovery(lockPath, "{}", guardRefusingAfter(0).guard)).rejects.toThrow("replaced");
      await expect(fs.readdir(tempDir)).resolves.toEqual([]);
      await expect(recordDeadLockRecovery(lockPath, "{}", guardRefusingAfter(1).guard)).rejects.toThrow("replaced");
      await expect(fs.readdir(path.join(tempDir, "recoveries"))).resolves.toEqual([]);
    });
  });
});

describe("lock creation proof and native error restating", () => {
  it("reads the one-link rule from the same snapshot as the entry identity", async () => {
    await withTempDir("pm-lock-proof-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const lockPath = getLockPath(pmRoot, "x");
      const directory = await bindConfinedLockDirectory(pmRoot, lockPath, "x");
      const handle = await fs.open(directory.entryPath("x.lock"), "wx");
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let linked = false;
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        const stats = await realLstat(...args);
        if (linked || path.basename(String(args[0])) !== "x.lock") return stats;
        // A second name appears after the handle was sampled, before the entry is read.
        linked = true;
        return Object.assign(Object.create(Object.getPrototypeOf(stats) as object) as object, stats, { nlink: 2n });
      }) as unknown as typeof fs.lstat);
      try {
        const error = await captureRefusal(() => verifyConfinedLockCreation({ pmRoot, lockPath, id: "x", handle, directory }));
        expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      } finally {
        await handle.close();
        await directory.close();
      }
    });
  });

  it.skipIf(process.platform !== "linux")("restates descriptor paths in native errors, literally, and keeps their codes", async () => {
    await withTempDir("pm-lock-proof-", async (tempDir) => {
      // A tracker under a directory whose name is a replacement pattern.
      const parent = path.join(tempDir, "$&");
      await fs.mkdir(parent);
      const { pmRoot } = await makeTracker(parent);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const lockPath = getLockPath(pmRoot, "x");
      const directory = await bindConfinedLockDirectory(pmRoot, lockPath, "x");
      try {
        expect(directory.bound).toBe(true);
        const trackerDir = path.dirname(lockPath);
        const native = Object.assign(new Error(`EEXIST: file already exists, mkdir '${directory.root}/recoveries'`), {
          code: "EEXIST",
          path: `${directory.root}/recoveries`,
          dest: `${directory.root}/recoveries/x`,
        });
        expect(directory.restate(native)).toBe(native);
        expect(native).toMatchObject({
          code: "EEXIST",
          message: `EEXIST: file already exists, mkdir '${trackerDir}/recoveries'`,
          path: `${trackerDir}/recoveries`,
          dest: `${trackerDir}/recoveries/x`,
        });
        const refusal = new PmCliError(`refused ${directory.root}`, EXIT_CODE.CONFLICT);
        expect(directory.restate(refusal)).toBe(refusal);
        expect(refusal.message).toBe(`refused ${directory.root}`);
        expect(directory.restate("text")).toBe("text");
        const pathless = new Error(`ENOENT '${directory.root}/x.lock'`);
        expect((directory.restate(pathless) as Error).message).toBe(`ENOENT '${trackerDir}/x.lock'`);
        // A getter-only message is left as reported, even when it names the
        // descriptor path, and the error keeps its identity.
        const aborted = new DOMException(`aborted at '${directory.root}/x.lock'`, "AbortError");
        expect(directory.restate(aborted)).toBe(aborted);
        expect(aborted).toMatchObject({ name: "AbortError", code: 20, message: `aborted at '${directory.root}/x.lock'` });
      } finally {
        await directory.close();
      }
      const unbound = await bindConfinedLockDirectory(pmRoot, lockPath, "x", "darwin");
      const untouched = new Error("unchanged");
      expect(unbound.restate(untouched)).toBe(untouched);
      await expect(unbound.assertStepConfined()).resolves.toBeUndefined();
      await fs.rename(path.join(pmRoot, "locks"), path.join(pmRoot, "locks.orig"));
      await fs.mkdir(path.join(pmRoot, "locks"));
      await expect(unbound.assertStepConfined()).rejects.toMatchObject({ code: LOCK_PATH_UNSAFE_CODE });
    });
  });

  it.skipIf(!seesOwnProc)("names the tracker path when a dead-owner reclaim fails to record its audit", async () => {
    await withTempDir("pm-lock-proof-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      // A receipt from this host whose process identity no longer matches: a confirmed dead owner.
      const release = await acquireLock(pmRoot, "probe", 3600, "old-owner");
      const lockPath = path.join(locksDir, "probe.lock");
      const receipt = JSON.parse(await fs.readFile(lockPath, "utf8")) as Record<string, unknown>;
      await fs.writeFile(lockPath, JSON.stringify({ ...receipt, process_start_identity: "0" }));
      // recoveries/ is occupied by a file, so the audit directory cannot be made.
      await fs.writeFile(path.join(locksDir, "recoveries"), "occupied");

      let caught: unknown;
      try {
        await acquireLock(pmRoot, "probe", 3600, "repro", false, true, 0);
      } catch (error: unknown) {
        caught = error;
      }
      await release();

      expect(caught).toMatchObject({ code: "lock_storage_failed", cause: { code: "EEXIST" } });
      expect(String((caught as Error).message)).toContain(path.join(locksDir, "recoveries"));
      expect(String((caught as Error).message)).not.toContain("/proc/self/fd/");
    });
  });
});

describe("lock confinement after publication and at its edges", () => {
  for (const mode of ["bound", "unbound"] as const) {
    it.skipIf(!symlinkSupported || (mode === "bound" && process.platform !== "linux"))(
      `never returns a lease when the directory is moved away after the lock was published (${mode})`,
      async () => {
        await withTempDir("pm-lock-publish-", async (tempDir) => {
          const { pmRoot, outside } = await makeTracker(tempDir);
          const locksDir = path.join(pmRoot, "locks");
          await fs.mkdir(locksDir);
          if (mode === "unbound") withoutDescriptorBinding();
          const realOpen = fs.open.bind(fs);
          vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
            const handle = await realOpen(...args);
            if (args[1] === "wx" && path.basename(String(args[0])) === "probe.lock") {
              const realWrite = handle.writeFile.bind(handle);
              handle.writeFile = (async (...writeArgs: Parameters<typeof handle.writeFile>) => {
                await realWrite(...writeArgs);
                await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
                await fs.symlink(outside, locksDir, "dir");
              }) as typeof handle.writeFile;
            }
            return handle;
          });

          const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

          expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_replaced" });
          const published = path.join(pmRoot, "locks.orig", "probe.lock");
          const residue = await fs.lstat(published, { bigint: true });
          // Only the held descriptor can show where the moved directory went.
          expect(lockResidue(error)).toEqual({
            dev: residue.dev.toString(),
            ino: residue.ino.toString(),
            ...(mode === "bound" ? { path: path.join(await fs.realpath(path.join(pmRoot, "locks.orig")), "probe.lock") } : {}),
          });
          expect(JSON.parse(await fs.readFile(published, "utf8"))).toMatchObject({ owner: "repro" });
          expect(await fs.readdir(outside)).toEqual([]);
        });
      },
    );
  }

  it("leaves a failed gate in place when the directory was replaced while its owner write failed", async () => {
    await withTempDir("pm-lock-publish-", async (tempDir) => {
      const lockPath = path.join(tempDir, "probe.lock");
      const gatePath = `${lockPath}.stale-cleanup`;
      vi.spyOn(fs, "writeFile").mockRejectedValueOnce(Object.assign(new Error("no space left on device"), { code: "ENOSPC" }));
      await expect(lockInternals.acquireStaleCleanupGate(lockPath, "probe", guardRefusingAfter(2).guard)).rejects.toThrow("replaced");
      await expect(fs.readdir(gatePath)).resolves.toEqual([]);
    });
  });

  it.skipIf(!symlinkSupported)("walks again between the contention classification and the symlink check", async () => {
    await withTempDir("pm-lock-publish-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      await fs.writeFile(path.join(locksDir, "probe.lock"), freshPeerLock("first"));
      // The replacement's entry is a symlink; inspecting it would refuse for the wrong directory.
      await fs.symlink(path.join(outside, "elsewhere"), path.join(outside, "probe.lock"));
      withoutDescriptorBinding();
      let armed = false;
      const realOpen = fs.open.bind(fs);
      vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        if (args[1] !== "wx" || path.basename(String(args[0])) !== "probe.lock") return realOpen(...args);
        armed = true;
        throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
      });
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        const stats = await realLstat(...args);
        if (armed && path.basename(String(args[0])) === "probe.lock") {
          armed = false;
          await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
          await fs.symlink(outside, locksDir, "dir");
        }
        return stats;
      }) as unknown as typeof fs.lstat);

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro", false, true, 0));

      expect(error.context).toMatchObject({ code: LOCK_PATH_UNSAFE_CODE, reason: "lock_directory_replaced" });
    });
  });

  it.skipIf(process.platform !== "linux")("the health scan and a gc preview refuse to report on a bound directory replaced during the scan", async () => {
    await withTempDir("pm-lock-report-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const probe = await bindConfinedLockDirectory(pmRoot, path.join(locksDir, "probe.lock"), "probe");
      const bound = probe.bound;
      await probe.close();
      await fs.rmdir(locksDir);
      const stale = JSON.stringify({ id: "a", owner: "x", created_at: "2000-01-01T00:00:00.000Z", ttl_seconds: 1 });
      let replacements = 0;
      const replaceDuringScan = async (content = stale) => {
        await fs.mkdir(locksDir);
        await fs.writeFile(path.join(locksDir, "a.lock"), content);
        // Once the scan has listed the directory, a real directory takes its place.
        return async () => {
          replacements += 1;
          await fs.rename(locksDir, `${locksDir}.orig-${replacements}`);
          await fs.mkdir(locksDir);
          return [] as string[];
        };
      };

      const health = await replaceDuringScan();
      const realReadFile = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      const readSpy = vi.spyOn(fs, "readFile").mockImplementationOnce((async (...args: unknown[]) => {
        const content = await realReadFile(...args);
        // The scan's only read is the lock entry, bound or by pathname.
        expect(String(args[0])).toMatch(/a\.lock$/u);
        await health();
        return content;
      }) as never);
      const scanError = await captureRefusal(() => scanLockHealth(pmRoot));
      expect(scanError.context).toMatchObject({ reason: "lock_directory_replaced" });
      readSpy.mockRestore();

      await fs.rm(locksDir, { recursive: true });
      const onRead = await replaceDuringScan();
      const previewError = await captureRefusal(() => runLockGc(pmRoot, { dryRun: true, hooks: { onRead } }));
      expect(previewError.context).toMatchObject({ reason: "lock_directory_replaced" });

      // A live sweep checks right before each removal instead. Bound, with only an active lock, it
      // removes nothing and returns its result; unbound, the walk before the read already refuses.
      await fs.rm(locksDir, { recursive: true });
      const active = JSON.stringify({ id: "a", owner: "x", pid: process.pid, created_at: new Date().toISOString(), ttl_seconds: 3600 });
      const onLiveRead = await replaceDuringScan(active);
      const live = runLockGc(pmRoot, { dryRun: false, hooks: { onRead: onLiveRead } });
      if (bound) {
        await expect(live).resolves.toMatchObject({ removed: [], retained: ["locks/a.lock"] });
      } else {
        expect((await captureRefusal(() => live)).context).toMatchObject({ reason: "lock_directory_replaced" });
      }
    });
  });

  it.skipIf(process.platform !== "linux")("never reports a removal for a lock a peer cleared while the directory was replaced", async () => {
    await withTempDir("pm-lock-report-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const stale = JSON.stringify({ id: "a", owner: "x", created_at: "2000-01-01T00:00:00.000Z", ttl_seconds: 1 });
      const successor = JSON.stringify({ id: "a", owner: "peer", created_at: new Date().toISOString(), ttl_seconds: 3600 });
      await fs.writeFile(path.join(locksDir, "a.lock"), stale);
      const realReadFile = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let entryReads = 0;
      vi.spyOn(fs, "readFile").mockImplementation((async (...args: unknown[]) => {
        if (String(args[0]).endsWith(`${path.sep}a.lock`) && ++entryReads === 2) {
          // Before gc rereads the entry under its gate, a peer clears it, and a replacement
          // directory holding a successor lock of the same name takes the tracker path.
          await fs.unlink(path.join(locksDir, "a.lock"));
          await fs.rename(locksDir, `${locksDir}.orig`);
          await fs.mkdir(locksDir);
          await fs.writeFile(path.join(locksDir, "a.lock"), successor);
        }
        return realReadFile(...args);
      }) as never);
      const onWrite = vi.fn(async () => [] as string[]);

      // Bound, the reread finds the entry gone in the old directory, which is no longer the
      // tracker's; unbound, the gate's release walks and finds the directory replaced.
      const error = await captureRefusal(() => runLockGc(pmRoot, { dryRun: false, hooks: { onWrite } }));
      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      expect(entryReads).toBeGreaterThanOrEqual(2);
      expect(onWrite).not.toHaveBeenCalled();
      expect(await fs.readFile(path.join(locksDir, "a.lock"), "utf8")).toBe(successor);
    });
  });

  it.skipIf(!symlinkSupported || process.platform !== "linux")("walks again before listing an unbound locks directory", async () => {
    await withTempDir("pm-lock-publish-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      await fs.writeFile(path.join(outside, "foreign.lock"), "{}");
      // procfs cannot show the descriptor, and the directory is replaced while binding gives it up.
      const realStat = fs.stat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(fs, "stat").mockImplementation((async (...args: unknown[]) => {
        if (!String(args[0]).startsWith("/proc/self/fd/")) return realStat(...args);
        await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
        await fs.symlink(outside, locksDir, "dir");
        throw Object.assign(new Error("procfs unavailable"), { code: "ENOENT" });
      }) as unknown as typeof fs.stat);
      const onRead = vi.fn(async () => [] as string[]);

      const error = await captureRefusal(() => runLockGc(pmRoot, { dryRun: true, hooks: { onRead } }));

      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      expect(onRead).not.toHaveBeenCalled();
    });
  });

  it.skipIf(process.platform !== "linux")("stays unbound when the permission model denies writes through the descriptor path", async () => {
    await withTempDir("pm-lock-publish-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const lockPath = getLockPath(pmRoot, "x");
      const has = vi.fn((scope: string, reference?: string) => scope === "fs.read" || !String(reference).startsWith("/proc/self/fd/"));
      Object.defineProperty(process, "permission", { value: { has }, configurable: true });
      try {
        const directory = await bindConfinedLockDirectory(pmRoot, lockPath, "x");
        expect(directory.bound).toBe(false);
        expect(has).toHaveBeenCalledWith("fs.write", expect.stringMatching(/^\/proc\/self\/fd\/\d+$/u));
        await directory.close();
        has.mockReturnValue(true);
        const permitted = await bindConfinedLockDirectory(pmRoot, lockPath, "x");
        expect(permitted.bound).toBe(true);
        await permitted.close();
      } finally {
        Reflect.deleteProperty(process, "permission");
      }
    });
  });

  it.skipIf(!symlinkSupported || process.platform !== "linux")("binds a lock that lives directly in a symlinked tracker root", async () => {
    await withTempDir("pm-lock-publish-", async (tempDir) => {
      const realRoot = path.join(tempDir, "real-root");
      await fs.mkdir(realRoot);
      const pmRoot = path.join(tempDir, "linked-root");
      await fs.symlink(realRoot, pmRoot, "dir");
      const directory = await bindConfinedLockDirectory(pmRoot, path.join(pmRoot, "probe.lock"), "probe", "linux");
      try {
        expect(directory.bound).toBe(true);
      } finally {
        await directory.close();
      }
    });
  });

  it.skipIf(process.platform !== "linux")("keeps the caller's relative spelling of the tracker path in restated errors", async () => {
    await withTempDir("pm-lock-publish-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      const relativeRoot = path.relative(process.cwd(), pmRoot);
      const lockPath = getLockPath(relativeRoot, "x");
      const directory = await bindConfinedLockDirectory(relativeRoot, lockPath, "x");
      try {
        expect(directory.path).toBe(path.dirname(lockPath));
        expect(directory.describe(`EIO: i/o error, open '${directory.entryPath("x.lock")}'`)).toBe(`EIO: i/o error, open '${lockPath}'`);
      } finally {
        await directory.close();
      }
    });
  });

  it("reports the residue path only within the rendered diagnostics budget", () => {
    const pmRoot = "/tracker";
    const build = (residuePath: string) =>
      buildLockPathUnsafeError({ pmRoot, lockPath: "/tracker/locks/probe.lock", id: "probe", reason: "lock_directory_replaced", residue: { path: residuePath, dev: 7n, ino: 123456789n } });
    const fitting = build(`/${"p".repeat(LOCK_RESIDUE_PATH_MAX_BYTES - 1)}`);
    expect(lockResidue(fitting).path).toHaveLength(LOCK_RESIDUE_PATH_MAX_BYTES);
    // The rendered JSON and text keep the whole residue at the cap.
    expect(formatPmCliErrorForJson(fitting.message, fitting.exitCode, fitting.context)).toMatchObject({ details: { lock_residue: { ino: "123456789" } } });
    expect(formatPmCliErrorForDisplay(fitting.message, fitting.context)).toContain("123456789");
    const oversized = build(`/${"p".repeat(LOCK_RESIDUE_PATH_MAX_BYTES)}`);
    expect(lockResidue(oversized)).toEqual({ dev: "7", ino: "123456789" });
    // Control characters encode as six JSON bytes each: a path short in raw
    // bytes but over the cap once encoded is omitted, and the identity survives
    // the rendered diagnostics.
    const escaped = build(`/${"\u0001".repeat(300)}`);
    expect(Buffer.byteLength(`/${"\u0001".repeat(300)}`, "utf8")).toBeLessThan(LOCK_RESIDUE_PATH_MAX_BYTES);
    expect(lockResidue(escaped)).toEqual({ dev: "7", ino: "123456789" });
    expect(formatPmCliErrorForJson(escaped.message, escaped.exitCode, escaped.context)).toMatchObject({ details: { lock_residue: { dev: "7", ino: "123456789" } } });
  });
});

describe("lock creation ordering and sequential gate removal", () => {
  it.skipIf(!symlinkSupported)("walks before reading the created entry, so a directory restored after that read cannot pass", async () => {
    await withTempDir("pm-lock-order-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      withoutDescriptorBinding();
      swapBeforeExclusiveOpen("probe.lock", async () => {
        await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
        await fs.symlink(outside, locksDir, "dir");
      });
      // Should the entry be read through the replacement, the original returns right after.
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let restored = false;
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        const stats = await realLstat(...args);
        if (!restored && String(args[0]) === path.join(locksDir, "probe.lock")) {
          restored = true;
          await fs.unlink(locksDir);
          await fs.rename(path.join(pmRoot, "locks.orig"), locksDir);
        }
        return stats;
      }) as unknown as typeof fs.lstat);

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      expect(restored).toBe(false);
    });
  });

  it.skipIf(!symlinkSupported)("refuses the lease when releasing the gate finds the directory replaced after publication", async () => {
    await withTempDir("pm-lock-order-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      withoutDescriptorBinding();
      const realReadFile = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let swapped = false;
      vi.spyOn(fs, "readFile").mockImplementation((async (...args: unknown[]) => {
        const content = await realReadFile(...args);
        if (!swapped && String(args[0]).endsWith(path.join("probe.lock.stale-cleanup", "owner.json"))) {
          swapped = true;
          await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
          await fs.symlink(outside, locksDir, "dir");
        }
        return content;
      }) as unknown as typeof fs.readFile);

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(swapped).toBe(true);
      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      const published = path.join(pmRoot, "locks.orig", "probe.lock");
      const residue = await fs.lstat(published, { bigint: true });
      // The replacement is not the verified directory, so no path is inspected there.
      expect(lockResidue(error)).toEqual({ dev: residue.dev.toString(), ino: residue.ino.toString() });
      expect(JSON.parse(await fs.readFile(published, "utf8"))).toMatchObject({ owner: "repro" });
      expect(await fs.readdir(outside)).toEqual([]);
    });
  });

  it("removes a gate tree one awaited step at a time and reports failures", async () => {
    await withTempDir("pm-lock-order-", async (tempDir) => {
      const gate = path.join(tempDir, "probe.lock.stale-cleanup");
      await fs.mkdir(path.join(gate, "nested"), { recursive: true });
      await fs.writeFile(path.join(gate, "owner.json"), "{}");
      await fs.writeFile(path.join(gate, "nested", "extra"), "x");
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(true);
      await expect(fs.readdir(tempDir)).resolves.toEqual([]);
      // Already gone: nothing to remove.
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(true);

      const fail = (code: string) => Object.assign(new Error(code), { code });
      await fs.mkdir(gate);
      await fs.writeFile(path.join(gate, "owner.json"), "{}");
      vi.spyOn(fs, "lstat").mockRejectedValueOnce(fail("EIO"));
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(false);
      vi.spyOn(fs, "unlink").mockRejectedValueOnce(fail("EPERM"));
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(false);
      vi.spyOn(fs, "readdir").mockRejectedValueOnce(fail("EIO"));
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(false);
      // A guard refusal between steps propagates: here right before the
      // unlink, so the entry remains.
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate, guardRefusingAfter(3).guard)).rejects.toThrow("replaced");
      await expect(fs.readdir(gate)).resolves.toEqual(["owner.json"]);
      // A child or the directory removed concurrently counts as removed.
      vi.spyOn(fs, "readdir").mockRejectedValueOnce(fail("ENOENT"));
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(true);
      vi.spyOn(fs, "unlink").mockRejectedValueOnce(fail("ENOENT"));
      vi.spyOn(fs, "rmdir").mockRejectedValueOnce(fail("ENOENT"));
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(true);
      vi.restoreAllMocks();
      await fs.rm(gate, { recursive: true, force: true });
    });
  });
});

describe("residue lookup keeps what the proof established", () => {
  it.skipIf(!symlinkSupported)("never inspects a replacement directory when the entry proved the create landed in the verified one", async () => {
    await withTempDir("pm-lock-proofkeep-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      await fs.writeFile(path.join(outside, "probe.lock"), freshPeerLock("peer"));
      withoutDescriptorBinding();
      // The entry read matches; the directory is replaced before the re-check after it.
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let swapped = false;
      const inspected: string[] = [];
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        if (swapped) inspected.push(String(args[0]));
        const stats = await realLstat(...args);
        if (!swapped && String(args[0]) === path.join(locksDir, "probe.lock")) {
          swapped = true;
          await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
          await fs.symlink(outside, locksDir, "dir");
        }
        return stats;
      }) as unknown as typeof fs.lstat);

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      expect(lockResidue(error)).not.toHaveProperty("path");
      const outsideReal = await fs.realpath(outside);
      expect(inspected.filter((entry) => entry.startsWith(outsideReal) || entry.startsWith(outside))).toEqual([]);
    });
  });
});

describe("recovery directories and unlistable gates", () => {
  it("never recreates a lock directory removed before the recovery audit, and reuses an existing recoveries directory", async () => {
    await withTempDir("pm-lock-recover-", async (tempDir) => {
      const locksDir = path.join(tempDir, "locks");
      const lockPath = path.join(locksDir, "probe.lock");
      await expect(recordDeadLockRecovery(lockPath, "{}")).rejects.toMatchObject({ code: "ENOENT" });
      await expect(fs.readdir(tempDir)).resolves.toEqual([]);
      await fs.mkdir(path.join(locksDir, "recoveries"), { recursive: true });
      await recordDeadLockRecovery(lockPath, "{}");
      await expect(fs.readdir(path.join(locksDir, "recoveries"))).resolves.toHaveLength(1);
    });
  });

  it("retires an expired gate only into an existing or newly made recoveries directory beside it", async () => {
    await withTempDir("pm-lock-recover-", async (tempDir) => {
      const lockPath = path.join(tempDir, "probe.lock");
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(path.join(gatePath, "owner.json"), `${JSON.stringify({ token: "t", pid: 999_999_999, created_at: new Date(0).toISOString() })}\n`);
      const old = new Date(Date.now() - 24 * 3600 * 1000);
      await fs.utimes(gatePath, old, old);
      // recoveries/ is a file: the gate is not retired, and acquisition stays contended.
      await fs.writeFile(path.join(tempDir, "recoveries"), "occupied");
      await expect(lockInternals.acquireStaleCleanupGate(lockPath, "probe")).resolves.toBeNull();
      await expect(fs.readdir(gatePath)).resolves.toEqual(["owner.json"]);
    });
  });

  it("removes an empty gate without listing it, and walks only a non-empty one", async () => {
    await withTempDir("pm-lock-recover-", async (tempDir) => {
      const gate = path.join(tempDir, "probe.lock.stale-cleanup");
      await fs.mkdir(gate);
      const readdir = vi.spyOn(fs, "readdir");
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(true);
      expect(readdir).not.toHaveBeenCalled();
      await expect(fs.readdir(tempDir)).resolves.toEqual([]);

      const fail = (code: string) => Object.assign(new Error(code), { code });
      await fs.mkdir(gate);
      // Some platforms report a non-empty directory as EEXIST; both fall back to the walk.
      vi.spyOn(fs, "rmdir").mockRejectedValueOnce(fail("EEXIST"));
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(true);
      await fs.mkdir(gate);
      vi.spyOn(fs, "rmdir").mockRejectedValueOnce(fail("EACCES"));
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(false);
      vi.spyOn(fs, "rmdir").mockRejectedValueOnce(fail("ENOENT"));
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(true);
      vi.restoreAllMocks();
      await fs.rm(gate, { recursive: true, force: true });
    });
  });
});

describe("recovery directory inspection and raw gate entry names", () => {
  it("checks the directory before inspecting an existing recoveries entry", async () => {
    await withTempDir("pm-lock-raw-", async (tempDir) => {
      const lockPath = path.join(tempDir, "probe.lock");
      await fs.mkdir(path.join(tempDir, "recoveries"));
      const lstat = vi.spyOn(fs, "lstat");
      await expect(recordDeadLockRecovery(lockPath, "{}", guardRefusingAfter(1).guard)).rejects.toThrow("replaced");
      expect(lstat).not.toHaveBeenCalled();
      // An inspection that fails keeps its native error.
      lstat.mockRejectedValueOnce(Object.assign(new Error("io failure"), { code: "EIO" }));
      await expect(recordDeadLockRecovery(lockPath, "{}")).rejects.toMatchObject({ code: "EIO" });
    });
  });

  it.skipIf(process.platform !== "linux")("removes a gate entry whose name is not valid UTF-8", async () => {
    await withTempDir("pm-lock-raw-", async (tempDir) => {
      const gate = path.join(tempDir, "probe.lock.stale-cleanup");
      await fs.mkdir(gate);
      // "caf\xe9": Latin-1, not UTF-8.
      await fs.writeFile(Buffer.concat([Buffer.from(`${gate}/`), Buffer.from([0x63, 0x61, 0x66, 0xe9])]), "x");
      await expect(lockInternals.removeStaleCleanupGateDirectory(gate)).resolves.toBe(true);
      await expect(fs.readdir(tempDir)).resolves.toEqual([]);
    });
  });
});

describe("symlinked lock entries are never followed", () => {
  it("reads entries with O_NOFOLLOW where the runtime defines it", () => {
    expect(lockEntryReadFlags({ O_RDONLY: 0, O_NOFOLLOW: 4 })).toBe(4);
    expect(lockEntryReadFlags({ O_RDONLY: 0 })).toBe(0);
  });

  it.skipIf(!symlinkSupported)("keeps a symlinked entry as unreadable in the sweep, the health scan and a lock read", async () => {
    await withTempDir("pm-lock-nofollow-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      // The target lies outside the tracker; following the link would read it.
      const target = path.join(outside, "target.lock");
      await fs.writeFile(target, "not a lock record\n", "utf8");
      const alias = path.join(locksDir, "alias.lock");
      await fs.symlink(target, alias);

      const result = await runLockGc(pmRoot, { dryRun: false });
      expect(result.warnings).toContain("lock_unreadable:alias.lock");
      expect(result.warnings.filter((warning) => warning.includes("unparseable"))).toEqual([]);
      expect((await fs.lstat(alias)).isSymbolicLink()).toBe(true);
      expect(await fs.readFile(target, "utf8")).toBe("not a lock record\n");

      expect(await scanLockHealth(pmRoot)).toMatchObject({ scanned: 1, unreadable_lock_count: 1, unparseable_lock_count: 0 });
      expect(await lockInternals.readLockInfo(alias, false)).toEqual({ info: null, warnings: ["lock_info_read_failed"] });
    });
  });

  it.skipIf(!descriptorFlagsAvailable)("propagates a read hook's AbortError unchanged through the bound sweep", async () => {
    await withTempDir("pm-lock-nofollow-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      await fs.mkdir(path.join(pmRoot, "locks"));
      await fs.writeFile(path.join(pmRoot, "locks", "x.lock"), "{}\n", "utf8");
      const controller = new AbortController();
      controller.abort();
      const error = await runLockGc(pmRoot, {
        dryRun: false,
        hooks: {
          onRead: async () => {
            controller.signal.throwIfAborted();
            return [];
          },
        },
      }).catch((caught: unknown) => caught);
      expect(error).toBe(controller.signal.reason);
      expect(error).toMatchObject({ name: "AbortError", code: 20 });
    });
  });
});

describe("creation checks that a bound directory cannot skip", () => {
  it.skipIf(!descriptorFlagsAvailable)("reports a bound failed initialization in a moved directory instead of removing it", async () => {
    await withTempDir("pm-lock-bound-init-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const realOpen = fs.open.bind(fs);
      vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        const handle = await realOpen(...args);
        if (args[1] === "wx" && path.basename(String(args[0])) === "probe.lock") {
          handle.writeFile = (async () => {
            await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
            await fs.symlink(outside, locksDir, "dir");
            throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
          }) as typeof handle.writeFile;
        }
        return handle;
      });

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      // The binding still reached the moved directory, but the entry is left and named.
      const residue = await fs.lstat(path.join(pmRoot, "locks.orig", "probe.lock"), { bigint: true });
      expect(lockResidue(error)).toMatchObject({ dev: residue.dev.toString(), ino: residue.ino.toString() });
      expect(await fs.readdir(outside)).toEqual([]);
    });
  });

  it.skipIf(!symlinkSupported)("confirms the directory again after the creation hook", async () => {
    await withTempDir("pm-lock-hook-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      setActiveExtensionHooks({
        beforeCommand: [],
        afterCommand: [],
        onRead: [],
        onIndex: [],
        onWrite: [
          {
            layer: "project",
            name: "move-locks-during-create",
            run: async (context) => {
              if (context.op !== "lock:create") return;
              await fs.rename(locksDir, path.join(pmRoot, "locks.orig"));
              await fs.symlink(outside, locksDir, "dir");
            },
          },
        ],
      });

      const error = await captureRefusal(() => acquireLock(pmRoot, "probe", 30, "repro"));

      expect(error.context).toMatchObject({ reason: "lock_directory_replaced" });
      expect(await fs.readdir(path.join(pmRoot, "locks.orig"))).toContain("probe.lock");
      expect(await fs.readdir(outside)).toEqual([]);
    });
  });
});

/** Run `swap` right before the `nth` identity lstat of `target`, the check that precedes a step inside it. */
function swapBeforeSubdirectoryCheck(target: string, nth: number, swap: () => Promise<void>): void {
  const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
  let seen = 0;
  vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
    if (String(args[0]) === target && (args[1] as { bigint?: boolean } | undefined)?.bigint === true) {
      seen += 1;
      if (seen === nth) await swap();
    }
    return realLstat(...args);
  }) as never);
}

describe("nothing below the verified lock directory is followed through a symlink", () => {
  const ownerRecord = (token: string) => `${JSON.stringify({ pid: 2 ** 22 + 3, token })}\n`;

  it.skipIf(!symlinkSupported)("treats a symlinked gate, or a symlinked owner file, as an unknown owner", async () => {
    await withTempDir("pm-gate-owner-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      await fs.writeFile(path.join(outside, "owner.json"), ownerRecord("outside"));
      const linkedOwnerGate = path.join(locksDir, "a.lock.stale-cleanup");
      await fs.mkdir(linkedOwnerGate);
      await fs.symlink(path.join(outside, "owner.json"), path.join(linkedOwnerGate, "owner.json"));
      expect(await lockInternals.readStaleCleanupGateOwner(linkedOwnerGate)).toBeUndefined();
      const linkedGate = path.join(locksDir, "b.lock.stale-cleanup");
      await fs.symlink(outside, linkedGate, "dir");
      expect(await lockInternals.readStaleCleanupGateOwner(linkedGate)).toBeUndefined();
      // A missing gate is still absence, and a real one is read.
      expect(await lockInternals.readStaleCleanupGateOwner(path.join(locksDir, "c.lock.stale-cleanup"))).toBeNull();
    });
  });

  it("walks right before reading a gate owner, and a refusal there propagates", async () => {
    await withTempDir("pm-gate-owner-", async (tempDir) => {
      const { pmRoot } = await makeTracker(tempDir);
      const gate = path.join(pmRoot, "locks", "a.lock.stale-cleanup");
      await fs.mkdir(gate, { recursive: true });
      await fs.writeFile(path.join(gate, "owner.json"), ownerRecord("ours"));
      const readFileSpy = vi.spyOn(fs, "readFile");
      const refusal = new PmCliError("lock directory replaced", EXIT_CODE.CONFLICT);
      await expect(
        lockInternals.readStaleCleanupGateOwner(gate, async () => {
          throw refusal;
        }),
      ).rejects.toBe(refusal);
      expect(readFileSpy).not.toHaveBeenCalled();
      readFileSpy.mockRestore();
      // A gate that cannot be inspected has an unknown owner.
      vi.spyOn(fs, "lstat").mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "EACCES" }));
      expect(await lockInternals.readStaleCleanupGateOwner(gate)).toBeUndefined();
    });
  });

  it.skipIf(!symlinkSupported)("stops removing a gate that was replaced by a symlink after it was listed", async () => {
    await withTempDir("pm-gate-remove-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const gate = path.join(locksDir, "a.lock.stale-cleanup");
      await fs.mkdir(gate);
      await fs.writeFile(path.join(gate, "owner.json"), ownerRecord("ours"));
      await fs.writeFile(path.join(outside, "owner.json"), ownerRecord("peer"));
      const realReaddir = fs.readdir.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(fs, "readdir").mockImplementation((async (...args: unknown[]) => {
        const names = await realReaddir(...args);
        if (String(args[0]) === gate) {
          await fs.rename(gate, `${gate}.orig`);
          await fs.symlink(outside, gate, "dir");
        }
        return names;
      }) as never);

      expect(await lockInternals.removeStaleCleanupGateDirectory(gate)).toBe(false);
      expect(await fs.readFile(path.join(outside, "owner.json"), "utf8")).toBe(ownerRecord("peer"));
    });
  });

  it("stops removing a gate that disappears after it was listed", async () => {
    await withTempDir("pm-gate-remove-", async (tempDir) => {
      const gate = path.join(tempDir, "a.lock.stale-cleanup");
      await fs.mkdir(gate);
      await fs.writeFile(path.join(gate, "owner.json"), ownerRecord("ours"));
      const realReaddir = fs.readdir.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(fs, "readdir").mockImplementation((async (...args: unknown[]) => {
        const names = await realReaddir(...args);
        // A peer removes the gate between the listing and the first step inside it.
        if (String(args[0]) === gate) await fs.rm(gate, { recursive: true });
        return names;
      }) as never);

      // Removal stops at the missing directory, and a gate that is gone counts as removed.
      expect(await lockInternals.removeStaleCleanupGateDirectory(gate)).toBe(true);
      await expect(fs.lstat(gate)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("looks each enclosing directory up once per step when removing a deep gate tree", async () => {
    await withTempDir("pm-gate-remove-", async (tempDir) => {
      const gate = path.join(tempDir, "a.lock.stale-cleanup");
      const depth = 12;
      const deepest = path.join(gate, ...Array.from({ length: depth }, (_, index) => `d${index}`));
      await fs.mkdir(deepest, { recursive: true });
      await fs.writeFile(path.join(deepest, "leaf"), "x");
      let walks = 0;
      const walk = async () => {
        walks += 1;
      };

      expect(await lockInternals.removeStaleCleanupGateDirectory(gate, walk)).toBe(true);
      await expect(fs.lstat(gate)).rejects.toMatchObject({ code: "ENOENT" });
      // A handful of steps per level, each re-proving the levels above it once.
      expect(walks).toBeLessThanOrEqual(4 * (depth + 2) ** 2);
    });
  });

  it.skipIf(!symlinkSupported)("never writes a gate owner through a symlink put in place of the new gate", async () => {
    await withTempDir("pm-gate-create-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      await fs.mkdir(locksDir);
      const lockPath = path.join(locksDir, "a.lock");
      const gate = `${lockPath}.stale-cleanup`;
      // The first identity lstat records the new gate; the second checks it before the owner write.
      swapBeforeSubdirectoryCheck(gate, 2, async () => {
        await fs.rename(gate, `${gate}.orig`);
        await fs.symlink(outside, gate, "dir");
      });
      const release = await lockInternals.acquireStaleCleanupGate(lockPath, "a", undefined);
      expect(await fs.readdir(outside)).toEqual([]);
      await release?.();
    });
  });

  it.skipIf(!symlinkSupported)("never retires a gate into a recoveries directory replaced by a symlink", async () => {
    await withTempDir("pm-gate-retire-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      const recoveries = path.join(locksDir, "recoveries");
      await fs.mkdir(recoveries, { recursive: true });
      const gate = path.join(locksDir, "a.lock.stale-cleanup");
      await fs.mkdir(gate);
      await fs.writeFile(path.join(gate, "owner.json"), ownerRecord("dead"));
      const realReadFile = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(fs, "readFile").mockImplementation((async (...args: unknown[]) => {
        const content = await realReadFile(...args);
        // The owner reread is when retirement checks the generation.
        if (String(args[0]) === path.join(gate, "owner.json")) {
          await fs.rename(recoveries, `${recoveries}.orig`);
          await fs.symlink(outside, recoveries, "dir");
        }
        return content;
      }) as never);

      expect(await lockInternals.retireCleanupGateGeneration(gate, "dead", undefined)).toBe(false);
      expect(await fs.readdir(outside)).toEqual([]);
      expect((await fs.lstat(gate)).isDirectory()).toBe(true);
    });
  });

  it.skipIf(!symlinkSupported)("never writes a recovery audit through a recoveries directory replaced by a symlink", async () => {
    await withTempDir("pm-recovery-audit-", async (tempDir) => {
      const { pmRoot, outside } = await makeTracker(tempDir);
      const locksDir = path.join(pmRoot, "locks");
      const recoveries = path.join(locksDir, "recoveries");
      await fs.mkdir(recoveries, { recursive: true });
      swapBeforeSubdirectoryCheck(recoveries, 1, async () => {
        await fs.rename(recoveries, `${recoveries}.orig`);
        await fs.symlink(outside, recoveries, "dir");
      });
      await expect(recordDeadLockRecovery(path.join(locksDir, "a.lock"), "{}", undefined)).rejects.toMatchObject({ code: "ENOTDIR" });
      expect(await fs.readdir(outside)).toEqual([]);
    });
  });
});

describe("a cleanup gate's initialization acts only on the directory it made", () => {
  const peerOwner = `${JSON.stringify({ pid: process.pid, token: "peer" })}\n`;

  async function gateFixture(tempDir: string) {
    const { pmRoot } = await makeTracker(tempDir);
    const locksDir = path.join(pmRoot, "locks");
    await fs.mkdir(locksDir);
    return path.join(locksDir, "a.lock.stale-cleanup");
  }

  /** What a peer does after reclaiming this attempt's expired, still-empty gate. */
  async function replaceWithPeerGate(gate: string): Promise<void> {
    await fs.rename(gate, `${gate}.reclaimed`);
    await fs.mkdir(gate);
    await fs.writeFile(path.join(gate, "owner.json"), peerOwner);
  }

  it("leaves a gate that a peer reclaimed and replaced while this attempt initialized", async () => {
    await withTempDir("pm-gate-init-", async (tempDir) => {
      const gate = await gateFixture(tempDir);
      // The peer's replacement is still initializing: it has no owner yet,
      // so only the identity check keeps this attempt out of it.
      swapBeforeSubdirectoryCheck(gate, 2, async () => {
        await fs.rename(gate, `${gate}.reclaimed`);
        await fs.mkdir(gate);
      });
      expect(await lockInternals.tryCreateStaleCleanupGate(gate, undefined)).toBeNull();
      expect(await fs.readdir(gate)).toEqual([]);
    });
  });

  it("treats an owner already recorded in the gate as contention and removes nothing", async () => {
    await withTempDir("pm-gate-init-", async (tempDir) => {
      const gate = await gateFixture(tempDir);
      let calls = 0;
      const guard = async () => {
        calls += 1;
        if (calls === 2) await fs.writeFile(path.join(gate, "owner.json"), peerOwner);
      };
      expect(await lockInternals.tryCreateStaleCleanupGate(gate, guard)).toBeNull();
      expect(await fs.readFile(path.join(gate, "owner.json"), "utf8")).toBe(peerOwner);
    });
  });

  it("cleans up a failed owner write only in the gate this attempt made", async () => {
    await withTempDir("pm-gate-init-", async (tempDir) => {
      const gate = await gateFixture(tempDir);
      const realWriteFile = fs.writeFile.bind(fs) as (...args: unknown[]) => Promise<void>;
      let replace = true;
      vi.spyOn(fs, "writeFile").mockImplementation((async (...args: unknown[]) => {
        if (String(args[0]) === path.join(gate, "owner.json") && replace) {
          replace = false;
          await replaceWithPeerGate(gate);
          throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
        }
        return realWriteFile(...args);
      }) as never);
      expect(await lockInternals.tryCreateStaleCleanupGate(gate, undefined)).toBeNull();
      expect(await fs.readFile(path.join(gate, "owner.json"), "utf8")).toBe(peerOwner);

      // Without a replacement, the failed initialization removes its own gate.
      await fs.rm(gate, { recursive: true });
      vi.mocked(fs.writeFile).mockImplementationOnce(async () => {
        throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      });
      await expect(lockInternals.tryCreateStaleCleanupGate(gate, undefined)).rejects.toMatchObject({ code: "ENOSPC" });
      await expect(fs.lstat(gate)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("gives up when the new gate cannot be inspected", async () => {
    await withTempDir("pm-gate-init-", async (tempDir) => {
      const gate = await gateFixture(tempDir);
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let failed = false;
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        if (String(args[0]) === gate && !failed) {
          failed = true;
          throw Object.assign(new Error("i/o error"), { code: "EIO" });
        }
        return realLstat(...args);
      }) as never);
      await expect(lockInternals.tryCreateStaleCleanupGate(gate, undefined)).rejects.toMatchObject({ code: "EIO" });
      // The directory cannot be identified as this attempt's, so it is left for expiry.
      expect((await fs.lstat(gate)).isDirectory()).toBe(true);
      expect(await fs.readdir(gate)).toEqual([]);
    });
  });
});

describe("every filesystem call below the lock directory follows a walk", () => {
  type TraceEntry = { kind: "guard" } | { kind: "fs"; call: string; target: string };

  /** Record each guard run and each filesystem call on a path below `locksDir`, in order. */
  function traceBelow(locksDir: string): { trace: TraceEntry[]; guard: () => Promise<void> } {
    const trace: TraceEntry[] = [];
    for (const call of ["lstat", "stat", "readFile", "writeFile", "mkdir", "rename", "readdir", "rmdir", "unlink", "open"] as const) {
      const real = (fs[call] as (...args: unknown[]) => Promise<unknown>).bind(fs);
      vi.spyOn(fs, call).mockImplementation((async (...args: unknown[]) => {
        const target = String(args[0]);
        if (target.startsWith(`${locksDir}${path.sep}`)) trace.push({ kind: "fs", call, target });
        return real(...args);
      }) as never);
    }
    return {
      trace,
      guard: async () => {
        trace.push({ kind: "guard" });
      },
    };
  }

  function unguardedCalls(trace: TraceEntry[]): string[] {
    return trace.flatMap((entry, index) =>
      entry.kind === "fs" && trace[index - 1]?.kind !== "guard" ? [`${entry.call} ${path.basename(entry.target)}`] : [],
    );
  }

  it("walks right before each call of gate creation, release, expiry, retirement, removal and the recovery audit", async () => {
    await withTempDir("pm-lock-trace-", async (tempDir) => {
      const locksDir = path.join(tempDir, "locks");
      await fs.mkdir(locksDir);
      const lockPath = path.join(locksDir, "probe.lock");
      const gatePath = `${lockPath}.stale-cleanup`;
      const { trace, guard } = traceBelow(locksDir);

      // Only the calls of the operations under test are checked, not the fixture's own.
      const checked: TraceEntry[] = [];
      const phase = async (run: () => Promise<unknown>) => {
        trace.length = 0;
        await run();
        checked.push(...trace);
      };
      // Creation and release.
      await phase(async () => (await lockInternals.acquireStaleCleanupGate(lockPath, "probe", guard))?.());
      // An expired gate of a dead owner is retired into recoveries/, and a new gate is taken.
      await fs.mkdir(gatePath);
      await fs.writeFile(path.join(gatePath, "owner.json"), `${JSON.stringify({ token: "t", pid: 2 ** 22 + 3 })}\n`);
      const old = new Date(Date.now() - 24 * 3600 * 1000);
      await fs.utimes(gatePath, old, old);
      await phase(async () => (await lockInternals.acquireStaleCleanupGate(lockPath, "probe", guard))?.());
      // A gate tree is removed step by step, and a recovery audit is written.
      await fs.mkdir(path.join(gatePath, "nested"), { recursive: true });
      await fs.writeFile(path.join(gatePath, "nested", "extra"), "x");
      await phase(async () => expect(await lockInternals.removeStaleCleanupGateDirectory(gatePath, guard)).toBe(true));
      await phase(() => recordDeadLockRecovery(lockPath, "{}", guard));

      expect(checked.some((entry) => entry.kind === "fs" && entry.call === "rename")).toBe(true);
      expect(checked.filter((entry) => entry.kind === "fs").length).toBeGreaterThan(20);
      expect(unguardedCalls(checked)).toEqual([]);
    });
  });
});
