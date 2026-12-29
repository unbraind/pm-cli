import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalDocument,
  normalizeItemMetadata,
  serializeItemDocument,
} from "../../../../src/core/item/item-format.js";
import {
  _testOnly as lockInternals,
  acquireLock,
} from "../../../../src/core/lock/lock.js";
import { isProcessIdentityAlive, readHostIdentity } from "../../../../src/core/shared/process-identity.js";
import {
  clearActiveExtensionHooks,
  setActiveExtensionHooks,
  setActiveExtensionServices,
  type ExtensionHookRegistry,
} from "../../../../src/core/extensions/index.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { renderPmCommand } from "../../../../src/core/shared/command-line.js";
import type { PmCliError } from "../../../../src/core/shared/errors.js";
import { getLockPath } from "../../../../src/core/store/paths.js";
import type { ItemMetadata } from "../../../../src/types/index.js";
import { targetsLockPath, unboundLockDirectory } from "../../../helpers/lockPaths.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const FIXED_TS = "2026-02-21T00:00:00.000Z";
const STALE_TS = "2000-01-01T00:00:00.000Z";

afterEach(() => {
  clearActiveExtensionHooks();
});

function baseItemMetadata(overrides: Partial<ItemMetadata> = {}): ItemMetadata {
  return {
    id: "pm-coverage",
    title: "Coverage",
    description: "Target branch coverage",
    type: "Task",
    status: "open",
    priority: 1,
    tags: ["coverage"],
    created_at: FIXED_TS,
    updated_at: FIXED_TS,
    ...overrides,
  };
}

describe("core/item/item-format additional branch coverage", () => {
  it("sorts dependency, log, and doc ties while preserving linked-test append order", () => {
    const normalized = normalizeItemMetadata(
      baseItemMetadata({
        dependencies: [
          {
            id: "PM-DEP",
            kind: "related",
            created_at: FIXED_TS,
            author: "  zed ",
          },
          { id: "pm-dep", kind: "blocks", created_at: FIXED_TS, author: " " },
          {
            id: "pm-aaa",
            kind: "child",
            created_at: FIXED_TS,
            author: " owner ",
          },
        ],
        comments: [
          { created_at: FIXED_TS, author: "zed", text: "beta" },
          { created_at: FIXED_TS, author: "beta", text: "alpha" },
          { created_at: FIXED_TS, author: "alpha", text: "beta" },
        ],
        files: [
          {
            path: String.raw`src\cli\main.ts`,
            scope: "project",
            note: "  normalized  ",
          },
        ],
        tests: [
          {
            scope: "project",
            path: String.raw`tests\unit\lock.spec.ts`,
            command: "pnpm test",
            timeout_seconds: 20,
            note: "z",
          },
          {
            scope: "project",
            path: String.raw`tests\unit\lock.spec.ts`,
            command: "pnpm test",
            timeout_seconds: 10,
            note: "b",
          },
          {
            scope: "project",
            path: String.raw`tests\unit\lock.spec.ts`,
            command: "pnpm test",
            timeout_seconds: 10,
            note: "a",
          },
        ],
        docs: [
          { path: "docs/spec.md", scope: "project", note: "z" },
          { path: "docs/spec.md", scope: "project", note: "a" },
        ],
      }),
    );

    expect(
      normalized.dependencies?.map((value) => `${value.id}:${value.kind}`),
    ).toEqual(["pm-aaa:child", "pm-dep:blocks", "PM-DEP:related"]);
    expect(
      normalized.comments?.map((value) => `${value.text}:${value.author}`),
    ).toEqual(["alpha:beta", "beta:alpha", "beta:zed"]);
    expect(normalized.files).toEqual([
      { path: "src/cli/main.ts", scope: "project", note: "normalized" },
    ]);
    expect(
      normalized.tests?.map(
        (value) => `${value.timeout_seconds}:${value.note}`,
      ),
    ).toEqual(["20:z", "10:b", "10:a"]);
    expect(normalized.docs?.map((value) => value.note)).toEqual(["a", "z"]);
  });

  it("preserves test order and uses note tie-break ordering for docs", () => {
    const normalized = normalizeItemMetadata(
      baseItemMetadata({
        tests: [
          {
            scope: "project",
            path: "tests/unit/same.spec.ts",
            command: "pnpm test",
            timeout_seconds: 42,
            note: "z",
          },
          {
            scope: "project",
            path: "tests/unit/same.spec.ts",
            command: "pnpm test",
            timeout_seconds: 42,
            note: "a",
          },
        ],
        docs: [
          { path: "docs/same.md", scope: "project", note: "z" },
          { path: "docs/same.md", scope: "project", note: "a" },
        ],
      }),
    );

    expect(normalized.tests?.map((value) => value.note)).toEqual(["z", "a"]);
    expect(normalized.docs?.map((value) => value.note)).toEqual(["a", "z"]);
  });

  it("covers dependency ordering and linked-test append stability", () => {
    const dependencySorted = normalizeItemMetadata(
      baseItemMetadata({
        dependencies: [
          {
            id: "pm-newer",
            kind: "related",
            created_at: "2026-02-21T00:00:02.000Z",
            author: "steve",
          },
          {
            id: "pm-older",
            kind: "related",
            created_at: "2026-02-21T00:00:01.000Z",
            author: "steve",
          },
        ],
      }),
    );
    expect(dependencySorted.dependencies?.map((value) => value.id)).toEqual([
      "pm-older",
      "pm-newer",
    ]);

    const scopeSorted = normalizeItemMetadata(
      baseItemMetadata({
        tests: [
          {
            scope: "project",
            path: "tests/unit/a.spec.ts",
            command: "pnpm test",
            timeout_seconds: 5,
            note: "a",
          },
          {
            scope: "global",
            path: "tests/unit/a.spec.ts",
            command: "pnpm test",
            timeout_seconds: 5,
            note: "a",
          },
        ],
      }),
    );
    expect(scopeSorted.tests?.map((value) => value.scope)).toEqual([
      "project",
      "global",
    ]);

    const pathSorted = normalizeItemMetadata(
      baseItemMetadata({
        tests: [
          {
            scope: "project",
            path: "tests/unit/b.spec.ts",
            command: "pnpm test",
            timeout_seconds: 5,
            note: "a",
          },
          {
            scope: "project",
            path: "tests/unit/a.spec.ts",
            command: "pnpm test",
            timeout_seconds: 5,
            note: "a",
          },
        ],
      }),
    );
    expect(pathSorted.tests?.map((value) => value.path)).toEqual([
      "tests/unit/b.spec.ts",
      "tests/unit/a.spec.ts",
    ]);

    const commandSorted = normalizeItemMetadata(
      baseItemMetadata({
        tests: [
          {
            scope: "project",
            path: "tests/unit/a.spec.ts",
            command: "z-run",
            timeout_seconds: 5,
            note: "a",
          },
          {
            scope: "project",
            path: "tests/unit/a.spec.ts",
            command: "a-run",
            timeout_seconds: 5,
            note: "a",
          },
        ],
      }),
    );
    expect(commandSorted.tests?.map((value) => value.command)).toEqual([
      "z-run",
      "a-run",
    ]);

    const timeoutSorted = normalizeItemMetadata(
      baseItemMetadata({
        tests: [
          {
            scope: "project",
            path: "tests/unit/a.spec.ts",
            command: "pnpm test",
            timeout_seconds: 20,
            note: "a",
          },
          {
            scope: "project",
            path: "tests/unit/a.spec.ts",
            command: "pnpm test",
            timeout_seconds: 10,
            note: "a",
          },
        ],
      }),
    );
    expect(timeoutSorted.tests?.map((value) => value.timeout_seconds)).toEqual([
      20, 10,
    ]);
  });

  it("covers nullish fallback branches for optional test/doc sort keys", () => {
    const normalized = normalizeItemMetadata(
      baseItemMetadata({
        tests: [
          { scope: "project", path: "tests/unit/fallback.spec.ts" },
          {
            scope: "project",
            path: "tests/unit/fallback.spec.ts",
            command: " ",
            timeout_seconds: undefined,
            note: " ",
          },
        ],
        docs: [
          { path: "docs/fallback.md", scope: "project" },
          { path: "docs/fallback.md", scope: "project", note: " " },
        ],
      }),
    );

    expect(normalized.tests).toEqual([
      { scope: "project", path: "tests/unit/fallback.spec.ts" },
      { scope: "project", path: "tests/unit/fallback.spec.ts" },
    ]);
    expect(normalized.docs).toEqual([
      { scope: "project", path: "docs/fallback.md" },
      { scope: "project", path: "docs/fallback.md" },
    ]);
  });

  it("covers optional-list empty paths and undefined body normalization", () => {
    const normalized = normalizeItemMetadata(baseItemMetadata());
    expect(normalized.dependencies).toBeUndefined();
    expect(normalized.comments).toBeUndefined();
    expect(normalized.notes).toBeUndefined();
    expect(normalized.learnings).toBeUndefined();
    expect(normalized.files).toBeUndefined();
    expect(normalized.tests).toBeUndefined();
    expect(normalized.docs).toBeUndefined();

    const serialized = serializeItemDocument({
      metadata: baseItemMetadata(),
      body: undefined as unknown as string,
    });
    expect(serialized.endsWith("\n")).toBe(true);
    const canonical = canonicalDocument({
      metadata: baseItemMetadata(),
      body: undefined as unknown as string,
    });
    expect(canonical.body).toBe("");
  });
});

describe("core/lock/lock additional branch coverage", () => {
  it("covers lock metadata helper branches directly", async () => {
    expect(lockInternals.parseLockInfo("null")).toEqual({
      info: null,
      warnings: ["lock_info_invalid_shape"],
    });
    expect(lockInternals.parseLockInfo("[]")).toEqual({
      info: null,
      warnings: ["lock_info_invalid_shape"],
    });
    expect(
      lockInternals.parseLockInfo(
        JSON.stringify({
          id: "pm-lock",
          pid: Number.NaN,
          owner: "owner",
          created_at: FIXED_TS,
          ttl_seconds: 60,
        }),
      ),
    ).toEqual({
      info: null,
      warnings: ["lock_info_invalid_shape"],
    });
    expect(
      lockInternals.parseLockInfo(
        JSON.stringify({
          id: "pm-lock",
          pid: 1,
          owner: "owner",
          created_at: FIXED_TS,
          ttl_seconds: 60,
        }),
      ),
    ).toMatchObject({
      info: { id: "pm-lock", owner: "owner", ttl_seconds: 60 },
      warnings: [],
    });
    expect(
      lockInternals.parseLockInfo(
        JSON.stringify({
          id: "pm-lock",
          pid: 1,
          owner: "owner",
          token: " ",
          created_at: FIXED_TS,
          ttl_seconds: 60,
        }),
      ),
    ).toEqual({
      info: null,
      warnings: ["lock_info_invalid_shape"],
    });
    expect(lockInternals.isErrno({ code: "ENOENT" }, "ENOENT")).toBe(true);
    expect(lockInternals.isErrno(null, "ENOENT")).toBe(false);
    expect(
      lockInternals.lockOwnerSuffix({
        id: "pm-lock",
        pid: 1,
        owner: "owner",
        created_at: FIXED_TS,
        ttl_seconds: 60,
      }),
    ).toBe(" (owner owner)");
    expect(lockInternals.lockOwnerSuffix(null)).toBe("");
    expect(lockInternals.isStaleLock(null, 60)).toBe(true);
    expect(
      await lockInternals.buildLockPayload("pm-lock", "owner", 60),
    ).toMatchObject({
      id: "pm-lock",
      pid: process.pid,
      owner: "owner",
      token: expect.any(String),
      ttl_seconds: 60,
    });

    const tempDir = await fs.mkdtemp(
      path.join(process.cwd(), ".tmp-lock-read-"),
    );
    try {
      await expect(
        lockInternals.readLockInfo(path.join(tempDir, "missing.lock")),
      ).resolves.toEqual({ info: null, warnings: [] });
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("resolves lock wait budgets from environment and caller fallbacks", () => {
    const previousWaitOverride = process.env.PM_LOCK_WAIT_MS;
    try {
      process.env.PM_LOCK_WAIT_MS = "75";
      expect(lockInternals.resolveLockWaitMs(10)).toBe(75);

      process.env.PM_LOCK_WAIT_MS = "invalid";
      expect(lockInternals.resolveLockWaitMs(10.9)).toBe(10);

      process.env.PM_LOCK_WAIT_MS = "75ms";
      expect(lockInternals.resolveLockWaitMs(10)).toBe(10);

      process.env.PM_LOCK_WAIT_MS = "75.5";
      expect(lockInternals.resolveLockWaitMs(10)).toBe(10);

      process.env.PM_LOCK_WAIT_MS = "999999999999999999999";
      expect(lockInternals.resolveLockWaitMs(10)).toBe(10);

      process.env.PM_LOCK_WAIT_MS = " ";
      expect(lockInternals.resolveLockWaitMs(3.8)).toBe(3);

      delete process.env.PM_LOCK_WAIT_MS;
      expect(lockInternals.resolveLockWaitMs(undefined)).toBe(0);
      expect(lockInternals.resolveLockWaitMs(-1)).toBe(0);
      expect(lockInternals.resolveLockWaitMs(Number.POSITIVE_INFINITY)).toBe(0);
    } finally {
      if (previousWaitOverride === undefined) {
        delete process.env.PM_LOCK_WAIT_MS;
      } else {
        process.env.PM_LOCK_WAIT_MS = previousWaitOverride;
      }
    }
  });

  it("retries evidenced Windows-style lock creation contention without hiding permission failures", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-windows-delete-pending";
      const lockPath = getLockPath(pmPath, id);
      const transientError = Object.assign(new Error("delete pending"), {
        code: "EPERM",
      });
      const missingPath = path.join(pmPath, "locks", "missing.lock");
      expect(
        await lockInternals.isLockCreateContention(
          { code: "EEXIST" },
          missingPath,
        ),
      ).toBe(true);
      expect(
        await lockInternals.isLockCreateContention(
          { code: "EINVAL" },
          missingPath,
        ),
      ).toBe(false);
      expect(
        await lockInternals.isLockCreateContention(
          transientError,
          missingPath,
          "linux",
        ),
      ).toBe(false);
      expect(
        await lockInternals.isLockCreateContention(
          transientError,
          missingPath,
          "win32",
        ),
      ).toBe(true);

      const lstatSpy = vi.spyOn(fs, "lstat");
      try {
        for (const code of ["EPERM", "EACCES", "EBUSY"]) {
          lstatSpy.mockRejectedValueOnce(
            Object.assign(new Error("path temporarily unavailable"), { code }),
          );
          expect(
            await lockInternals.isLockCreateContention(
              transientError,
              missingPath,
              "win32",
            ),
          ).toBe(true);
        }
      } finally {
        lstatSpy.mockRestore();
      }

      const accessSpy = vi
        .spyOn(fs, "access")
        .mockRejectedValueOnce(
          Object.assign(new Error("directory denied"), { code: "EACCES" }),
        );
      try {
        expect(
          await lockInternals.isLockCreateContention(
            transientError,
            missingPath,
            "win32",
          ),
        ).toBe(false);
      } finally {
        accessSpy.mockRestore();
      }

      await fs.writeFile(
        lockPath,
        `${JSON.stringify({
          id,
          pid: process.pid,
          owner: "departing-owner",
          created_at: new Date().toISOString(),
          ttl_seconds: 60,
        })}\n`,
      );
      const realOpen = fs.open.bind(fs);
      const realReadFile = fs.readFile.bind(fs);
      const openSpy = vi
        .spyOn(fs, "open")
        .mockRejectedValueOnce(transientError)
        .mockImplementation(realOpen);
      const readFileSpy = vi
        .spyOn(fs, "readFile")
        .mockImplementation(async (...args) => {
          const value = await realReadFile(...args);
          if (String(args[0]) === lockPath) {
            await fs.rm(lockPath, { force: true });
          }
          return value;
        });
      try {
        const release = await acquireLock(
          pmPath,
          id,
          60,
          "replacement-owner",
          false,
          false,
          100,
        );
        await expect(fs.readFile(lockPath, "utf8")).resolves.toContain(
          "replacement-owner",
        );
        await release();
      } finally {
        readFileSpy.mockRestore();
        openSpy.mockRestore();
      }
    });
  });

  it("dispatches extension lock lifecycle hooks for read create and release", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-hook-lifecycle";
      const lockPath = getLockPath(pmPath, id);
      const trace: string[] = [];
      const hooks: ExtensionHookRegistry = {
        beforeCommand: [],
        afterCommand: [],
        onWrite: [
          {
            layer: "project",
            name: "lock-write-hook",
            run: (context) => {
              trace.push(`write:${context.op}:${context.path}`);
            },
          },
        ],
        onRead: [
          {
            layer: "project",
            name: "lock-read-hook",
            run: (context) => {
              trace.push(`read:${context.path}`);
            },
          },
        ],
        onIndex: [],
      };
      setActiveExtensionHooks(hooks);

      const release = await acquireLock(pmPath, id, 60, "owner-a", false);
      await expect(
        acquireLock(pmPath, id, 60, "owner-b", false),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.CONFLICT,
      });
      await release();

      expect(trace).toEqual([
        `write:lock:create:${lockPath}`,
        `read:${lockPath}`,
        `write:lock:release:${lockPath}`,
      ]);
    });
  });

  it("does not let an old release remove a replacement lock", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-release-ownership";
      const lockPath = getLockPath(pmPath, id);
      const release = await acquireLock(pmPath, id, 60, "original-owner");
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({
          id,
          pid: process.pid,
          owner: "original-owner",
          token: "replacement-token",
          created_at: new Date().toISOString(),
          ttl_seconds: 60,
        })}\n`,
      );

      await release();

      await expect(fs.readFile(lockPath, "utf8")).resolves.toContain(
        "replacement-token",
      );
      await fs.rm(lockPath, { force: true });
    });
  });

  it("holds the stale-cleanup gate across ownership validation and release", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-release-replacement-race";
      const lockPath = getLockPath(pmPath, id);
      const releaseOriginal = await acquireLock(
        pmPath,
        id,
        60,
        "original-owner",
      );
      const originalUnlink = fs.unlink.bind(fs);
      let continueOriginalUnlink!: () => void;
      let signalOriginalUnlink!: () => void;
      const originalUnlinkStarted = new Promise<void>((resolve) => {
        signalOriginalUnlink = resolve;
      });
      const originalUnlinkMayContinue = new Promise<void>((resolve) => {
        continueOriginalUnlink = resolve;
      });
      let firstLockUnlink = true;
      const unlinkSpy = vi
        .spyOn(fs, "unlink")
        .mockImplementation(async (targetPath) => {
          if (targetsLockPath(targetPath, lockPath) && firstLockUnlink) {
            firstLockUnlink = false;
            signalOriginalUnlink();
            await originalUnlinkMayContinue;
          }
          await originalUnlink(targetPath);
        });
      try {
        const releasing = releaseOriginal();
        await originalUnlinkStarted;
        const replacementOutcome = await acquireLock(
          pmPath,
          id,
          -1,
          "replacement-owner",
          true,
          false,
          0,
        ).then(
          (release) => ({ status: "fulfilled" as const, release }),
          (reason: unknown) => ({ status: "rejected" as const, reason }),
        );
        continueOriginalUnlink();
        await releasing;
        expect(replacementOutcome).toMatchObject({
          status: "rejected",
          reason: { exitCode: EXIT_CODE.CONFLICT },
        });
        await expect(fs.access(lockPath)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        continueOriginalUnlink();
        unlinkSpy.mockRestore();
        await fs.rm(lockPath, { force: true });
      }
    });
  });

  it("dispatches stale lock unlink hook when forced stale removal succeeds", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-hook";
      const lockPath = getLockPath(pmPath, id);
      const writeOps: string[] = [];
      const hooks: ExtensionHookRegistry = {
        beforeCommand: [],
        afterCommand: [],
        onWrite: [
          {
            layer: "project",
            name: "lock-write-hook",
            run: (context) => {
              writeOps.push(context.op);
            },
          },
        ],
        onRead: [],
        onIndex: [],
      };
      setActiveExtensionHooks(hooks);
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );

      const release = await acquireLock(pmPath, id, 60, "owner-force", true);
      await release();

      expect(writeOps).toEqual([
        "lock:stale_remove",
        "lock:create",
        "lock:release",
      ]);
    });
  });

  it("treats malformed lock metadata as stale and requires force", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-malformed";
      const lockPath = getLockPath(pmPath, id);
      await fs.writeFile(lockPath, "{not-valid-json", "utf8");
      // A younger one can be a lock that is only now being written (pm-w35ygc).
      await fs.utimes(lockPath, new Date(STALE_TS), new Date(STALE_TS));

      await expect(
        acquireLock(pmPath, id, 60, "owner-a", false),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.CONFLICT,
        message: expect.stringContaining(`Lock ${id} is stale`),
      });
      await expect(
        acquireLock(pmPath, id, 60, "owner-a", false),
      ).rejects.toMatchObject({
        message: expect.stringContaining("lock_info_invalid_json"),
        // pm gc keeps a lock it cannot read, so the step is an owner-verified removal (Codex review round 2).
        context: {
          nextSteps: [
            `Remove locks/${id}.lock under ${path.relative(process.cwd(), pmPath)} once its owner is confirmed gone, then retry the same command. pm gc --scope locks keeps this lock: its metadata cannot be read or dated, or its own TTL has not run out.`,
          ],
        },
      });
    });
  });

  it("requires force for valid stale locks without warning suffixes", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-valid-stale-requires-force";
      const lockPath = getLockPath(pmPath, id);
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );

      await expect(
        acquireLock(pmPath, id, 60, "owner-a", false),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.CONFLICT,
        message: `Lock ${id} is stale; remove the expired lease, or rerun with --force where this command accepts it`,
        context: {
          code: "stale_lock_requires_override",
          details: { lock_id: id, lock_path: `locks/${id}.lock` },
          // Only PM_PATH selects this tracker, which can be set for this one command, so the step names it.
          nextSteps: [
            `Run ${renderPmCommand(["--pm-path", path.relative(process.cwd(), pmPath), "gc", "--scope", "locks"])} (add --dry-run to preview), then retry the same command.`,
          ],
        },
      });
    });
  });

  it("names a manual removal when the lock is stale only by the caller's shorter TTL, which pm gc does not use (Codex review round 3)", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-own-ttl-live";
      // 120 s old against its own 3600 s lease: gc keeps it, though a 60 s caller TTL judges it stale.
      const createdAt = new Date(Date.now() - 120_000).toISOString();
      await fs.writeFile(
        getLockPath(pmPath, id),
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: createdAt, ttl_seconds: 3600 })}\n`,
      );
      const error = await acquireLock(pmPath, id, 60, "owner-a", false).catch((caught: unknown) => caught as PmCliError);
      expect(error.context.code).toBe("stale_lock_requires_override");
      expect(error.context.nextSteps?.[0]).toContain("its own TTL has not run out");
    });
  });

  it("scopes the stale-lock cleanup to the tracker that holds the lock, and names a manual removal outside any tracker", async () => {
    await withTempPmPath(async ({ pmPath, tempRoot }) => {
      const id = "pm-lock-other-tracker";
      const stale = (lockId: string) =>
        `${JSON.stringify({ id: lockId, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 })}\n`;
      // Another tracker than the one this invocation resolves to (PM_PATH selects pmPath).
      const otherRoot = path.join(tempRoot, "other tracker", ".agents", "pm");
      await fs.mkdir(path.join(otherRoot, "locks"), { recursive: true });
      await fs.writeFile(path.join(otherRoot, "settings.json"), "{}\n");
      await fs.writeFile(getLockPath(otherRoot, id), stale(id));
      const other = await acquireLock(otherRoot, id, 60, "owner-a", false).catch((error: unknown) => error as PmCliError);
      expect((other as PmCliError).context.nextSteps).toEqual([
        `Run ${renderPmCommand(["--pm-path", path.relative(process.cwd(), otherRoot), "gc", "--scope", "locks"])} (add --dry-run to preview), then retry the same command.`,
      ]);

      // A lock root that is no tracker (for example the merge-driver lock under the git directory).
      const plainRoot = path.join(tempRoot, "plain");
      await fs.mkdir(path.join(plainRoot, "locks"), { recursive: true });
      await fs.writeFile(getLockPath(plainRoot, "merge-driver-config"), stale("merge-driver-config"));
      const plain = await acquireLock(plainRoot, "merge-driver-config", 60, "owner-a", false).catch((error: unknown) => error as PmCliError);
      expect((plain as PmCliError).context.nextSteps).toEqual([
        `Remove locks/merge-driver-config.lock under ${path.relative(process.cwd(), plainRoot)} once its owner is confirmed gone, then retry the same command.`,
      ]);
      expect(pmPath).not.toBe(otherRoot);

      // From inside the lock root, the path is spelled "." rather than left empty.
      const cwd = process.cwd();
      try {
        process.chdir(otherRoot);
        const here = await acquireLock(otherRoot, id, 60, "owner-a", false).catch((error: unknown) => error as PmCliError);
        expect((here as PmCliError).context.nextSteps).toEqual([
          "Run pm --pm-path . gc --scope locks (add --dry-run to preview), then retry the same command.",
        ]);
        // Without PM_PATH, which selects another tracker here, the directory is enough.
        vi.stubEnv("PM_PATH", undefined);
        const alone = await acquireLock(otherRoot, id, 60, "owner-a", false).catch((error: unknown) => error as PmCliError);
        vi.unstubAllEnvs();
        expect((alone as PmCliError).context.nextSteps).toEqual([
          "Run pm gc --scope locks (add --dry-run to preview), then retry the same command.",
        ]);
        process.chdir(plainRoot);
        const plainHere = await acquireLock(plainRoot, "merge-driver-config", 60, "owner-a", false).catch((error: unknown) => error as PmCliError);
        expect((plainHere as PmCliError).context.nextSteps).toEqual([
          "Remove locks/merge-driver-config.lock under . once its owner is confirmed gone, then retry the same command.",
        ]);
      } finally {
        process.chdir(cwd);
      }
    });
  });

  it("surfaces deterministic warning tokens when lock metadata cannot be read", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-read-failed";
      const lockPath = getLockPath(pmPath, id);
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 })}\n`,
      );
      const realReadFile = fs.readFile.bind(fs);
      const readSpy = vi
        .spyOn(fs, "readFile")
        .mockImplementation(async (targetPath, options) => {
          if (targetsLockPath(targetPath, lockPath)) {
            throw Object.assign(new Error("permission denied"), {
              code: "EACCES",
            });
          }
          return await realReadFile(targetPath, options);
        });
      try {
        await expect(
          acquireLock(pmPath, id, 60, "owner-a", false),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.CONFLICT,
          // Windows denies the read of a lock it is still removing with the same code.
          message: expect.stringContaining(process.platform === "win32" ? "lock_info_delete_pending" : "lock_info_read_failed"),
        });
      } finally {
        readSpy.mockRestore();
      }
    });
  });

  it("steals stale locks when forced and writes a replacement lock", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-force";
      const lockPath = getLockPath(pmPath, id);
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );

      const release = await acquireLock(pmPath, id, 60, "owner-force", true);
      const lockInfo = JSON.parse(await fs.readFile(lockPath, "utf8")) as {
        owner: string;
      };
      expect(lockInfo.owner).toBe("owner-force");
      await release();
      await expect(fs.access(lockPath)).rejects.toBeInstanceOf(Error);
    });
  });

  it("auto-removes stale locks without force when policy allows it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-auto-stale";
      const lockPath = getLockPath(pmPath, id);
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );

      const release = await acquireLock(
        pmPath,
        id,
        60,
        "owner-auto",
        false,
        false,
      );
      const lockInfo = JSON.parse(await fs.readFile(lockPath, "utf8")) as {
        owner: string;
      };
      expect(lockInfo.owner).toBe("owner-auto");
      await release();
      await expect(fs.access(lockPath)).rejects.toBeInstanceOf(Error);
    });
  });

  it("reports active lock conflicts with owning actor details", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-active";
      const lockPath = getLockPath(pmPath, id);
      const activeTs = new Date().toISOString();
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: activeTs, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );

      await expect(
        acquireLock(pmPath, id, 60, "owner-a", false),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.CONFLICT,
        message: expect.stringContaining("owner other-owner"),
      });
    });
  });

  it("reports active lock conflicts without owner suffix when owner metadata is empty", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-active-no-owner";
      const lockPath = getLockPath(pmPath, id);
      const activeTs = new Date().toISOString();
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "", created_at: activeTs, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );

      await expect(
        acquireLock(pmPath, id, 60, "owner-a", false),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.CONFLICT,
        message: "Item pm-lock-active-no-owner is locked (owner process unknown)",
        context: { item_id: "pm-lock-active-no-owner", reason: "lock_owner_unknown", recovery: { retry_after_ms: 250 } },
      });
    });
  });

  it("waits with bounded jitter before reporting an active lock conflict", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-active-wait";
      const lockPath = getLockPath(pmPath, id);
      const activeTs = new Date().toISOString();
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: activeTs, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );
      const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
      try {
        await expect(
          acquireLock(pmPath, id, 60, "owner-a", false, true, 2),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.CONFLICT,
          context: {
            code: "lock_conflict",
            recovery: {
              retry_after_ms: 250,
            },
          },
          message: expect.stringMatching(/after waiting \d+ms/),
        });
      } finally {
        randomSpy.mockRestore();
      }
    });
  });

  it("allows release callbacks to ignore missing lock files", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-release-missing";
      const lockPath = getLockPath(pmPath, id);
      const release = await acquireLock(pmPath, id, 60, "owner-a", false);

      await fs.unlink(lockPath);
      await expect(release()).resolves.toBeUndefined();
    });
  });

  it("retries owned release after a competing cleanup leaves the mutation gate", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-release-cleanup-busy";
      const lockPath = getLockPath(pmPath, id);
      const release = await acquireLock(pmPath, id, 60, "owner-a", false);
      const releaseCleanupGate = await lockInternals.acquireStaleCleanupGate(
        lockPath,
        id,
      );
      if (releaseCleanupGate === null) {
        throw new Error("expected stale cleanup gate release");
      }
      const originalMkdir = fs.mkdir.bind(fs);
      let signalContendedAttempt!: () => void;
      const contendedAttempt = new Promise<void>((resolve) => {
        signalContendedAttempt = resolve;
      });
      const mkdirSpy = vi
        .spyOn(fs, "mkdir")
        .mockImplementation(async (...args) => {
          try {
            return await originalMkdir(...args);
          } catch (error: unknown) {
            if (String(args[0]) === `${lockPath}.stale-cleanup`) {
              signalContendedAttempt();
            }
            throw error;
          }
        });
      try {
        const releasing = release();
        await contendedAttempt;
        await releaseCleanupGate();
        await expect(releasing).resolves.toBeUndefined();
        await expect(fs.access(lockPath)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        mkdirSpy.mockRestore();
        await releaseCleanupGate();
        await fs.rm(lockPath, { force: true });
      }
    });
  });

  it("retains an owned lock when the cleanup gate remains busy past its stale threshold", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-release-cleanup-timeout";
      const lockPath = getLockPath(pmPath, id);
      const release = await acquireLock(pmPath, id, 60, "owner-a", false);
      const releaseCleanupGate = await lockInternals.acquireStaleCleanupGate(
        lockPath,
        id,
      );
      if (releaseCleanupGate === null) {
        throw new Error("expected stale cleanup gate release");
      }
      vi.useFakeTimers();
      try {
        const releasing = release();
        await vi.advanceTimersByTimeAsync(11_000);
        await expect(releasing).resolves.toBeUndefined();
        await expect(fs.access(lockPath)).resolves.toBeUndefined();
      } finally {
        vi.useRealTimers();
        await releaseCleanupGate();
        await fs.rm(lockPath, { force: true });
      }
    });
  });

  it("abandons a contended release after the owned lock is replaced", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-release-cleanup-replaced";
      const lockPath = getLockPath(pmPath, id);
      const release = await acquireLock(pmPath, id, 60, "owner-a", false);
      const releaseCleanupGate = await lockInternals.acquireStaleCleanupGate(
        lockPath,
        id,
      );
      if (releaseCleanupGate === null) {
        throw new Error("expected stale cleanup gate release");
      }
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({
          id,
          pid: process.pid,
          owner: "replacement-owner",
          token: "replacement-token",
          created_at: new Date().toISOString(),
          ttl_seconds: 60,
        })}\n`,
      );
      try {
        await expect(release()).resolves.toBeUndefined();
        await expect(fs.readFile(lockPath, "utf8")).resolves.toContain(
          "replacement-token",
        );
      } finally {
        await releaseCleanupGate();
        await fs.rm(lockPath, { force: true });
      }
    });
  });

  it("creates missing lock directories before acquiring locks", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const missingRoot = path.join(pmPath, "..", "missing-lock-root");
      const id = "pm-lock-missing";
      const release = await acquireLock(missingRoot, id, 60, "owner-a", false);
      await expect(
        fs.access(getLockPath(missingRoot, id)),
      ).resolves.toBeUndefined();
      await release();
    });
  });

  it("falls back to stringified error text when acquire lock failure lacks a message", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      // Only the exclusive create fails; the lock directory still binds.
      const realOpen = fs.open.bind(fs);
      let failed = false;
      const openSpy = vi
        .spyOn(fs, "open")
        .mockImplementation(async (...args: Parameters<typeof fs.open>) => {
          if (args[1] === "wx" && !failed) {
            failed = true;
            throw new Error("   ");
          }
          return realOpen(...args);
        });
      try {
        await expect(
          acquireLock(pmPath, "pm-lock-empty-error", 60, "owner-a", false),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.GENERIC_FAILURE,
          message: expect.stringContaining(
            "Failed to acquire lock for pm-lock-empty-error: Error",
          ),
        });
      } finally {
        openSpy.mockRestore();
      }
    });
  });

  it("fails after bounded retries when forced stale lock removal cannot unlink file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-force-retry-fail";
      const lockPath = getLockPath(pmPath, id);
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );

      const realUnlink = fs.unlink.bind(fs);
      const unlinkSpy = vi
        .spyOn(fs, "unlink")
        .mockImplementation(async (targetPath) => {
          if (targetsLockPath(targetPath, lockPath)) {
            throw Object.assign(new Error("unlink denied"), { code: "EPERM" });
          }
          // The cleanup gate is still removed, so the stale unlink is reached.
          await realUnlink(targetPath);
        });

      try {
        await expect(
          acquireLock(pmPath, id, 60, "owner-force", true),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.CONFLICT,
          context: {
            code: "lock_conflict",
            recovery: {
              retry_after_ms: 250,
            },
          },
          message: expect.stringContaining(`Item ${id} is locked`),
        });
      } finally {
        unlinkSpy.mockRestore();
      }
    });
  });

  it("keeps the observed stale lock when another process owns cleanup", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-busy";
      const lockPath = getLockPath(pmPath, id);
      const fallbackLockInfo = {
        info: {
          id,
          pid: 1,
          owner: "fallback-owner",
          created_at: STALE_TS,
          ttl_seconds: 60,
        },
        warnings: [],
      };
      await fs.mkdir(`${lockPath}.stale-cleanup`);

      try {
        await expect(
          lockInternals.removeConfirmedStaleLock({
            directory: await unboundLockDirectory(lockPath, id),
            lockPath,
            id,
            ttlSeconds: 60,
            force: true,
            forceRequiredForStaleLock: false,
            staleRemovals: 0,
            waitBudgetMs: 10,
            startedAtMs: performance.now(),
            fallbackLockInfo,
          }),
        ).resolves.toEqual({
          lockInfo: fallbackLockInfo,
          shouldRetryCreate: false,
          staleRemovalCounted: false,
        });
      } finally {
        await fs.rm(`${lockPath}.stale-cleanup`, {
          recursive: true,
          force: true,
        });
      }
    });
  });

  it("does not count a stale removal when acquire sees a busy cleanup gate", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-busy-acquire";
      const lockPath = getLockPath(pmPath, id);
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );
      await fs.mkdir(`${lockPath}.stale-cleanup`);

      try {
        await expect(
          acquireLock(pmPath, id, 60, "owner-force", true, false, 0),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.CONFLICT,
          message: expect.stringContaining("owner other-owner"),
        });
      } finally {
        await fs.rm(`${lockPath}.stale-cleanup`, {
          recursive: true,
          force: true,
        });
      }
    });
  });

  it("recovers an expired stale cleanup gate before removing an abandoned lock", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-orphan";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "other-owner", created_at: STALE_TS, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );
      await fs.mkdir(gatePath);
      const orphanedAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);

      const release = await acquireLock(
        pmPath,
        id,
        60,
        "owner-force",
        true,
        false,
        0,
      );

      const lockInfo = JSON.parse(await fs.readFile(lockPath, "utf8")) as {
        owner: string;
      };
      expect(lockInfo.owner).toBe("owner-force");
      await expect(fs.access(gatePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await release();
    });
  });

  it("does not steal an expired stale cleanup gate owned by a live process", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-live-owner";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({ pid: process.pid, token: "active-owner" })}\n`,
        "utf8",
      );
      const orphanedAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);

      await expect(
        lockInternals.acquireStaleCleanupGate(lockPath, id),
      ).resolves.toBeNull();
      await expect(fs.access(gatePath)).resolves.toBeUndefined();
    });
  });

  it("retains a max-aged stale cleanup gate while its recorded owner is live", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-live-owner-too-old";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({ pid: process.pid, token: "reused-pid-owner" })}\n`,
        "utf8",
      );
      const orphanedAt = new Date(Date.now() - 10 * 60_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);

      await expect(
        lockInternals.acquireStaleCleanupGate(lockPath, id),
      ).resolves.toBeNull();
      await expect(fs.access(gatePath)).resolves.toBeUndefined();
    });
  });

  it("retains an expired cleanup gate whose live owner identity still matches", async (context) => {
    await withTempPmPath(async ({ pmPath }) => {
      const currentIdentity = await lockInternals.readProcessStartIdentity(
        process.pid,
      );
      if (currentIdentity === null) {
        context.skip("host does not expose process start identity");
      }
      const id = "pm-lock-stale-cleanup-matching-process";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({
          pid: process.pid,
          token: "matching-owner",
          process_start_identity: currentIdentity,
        })}\n`,
        "utf8",
      );
      const expiredAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, expiredAt, expiredAt);

      await expect(
        lockInternals.acquireStaleCleanupGate(lockPath, id),
      ).resolves.toBeNull();
      await expect(fs.access(gatePath)).resolves.toBeUndefined();
    });
  });

  it("retains an old live cleanup owner when process identity is unavailable", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-unavailable-process-identity";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({
          pid: process.pid,
          token: "unverifiable-owner",
          process_start_identity: "123",
        })}\n`,
        "utf8",
      );
      const expiredAt = new Date(Date.now() - 2 * 60 * 60_000);
      await fs.utimes(gatePath, expiredAt, expiredAt);
      const realReadFile = fs.readFile.bind(fs);
      const readFileSpy = vi
        .spyOn(fs, "readFile")
        .mockImplementation(async (targetPath, options) => {
          if (String(targetPath) === `/proc/${process.pid}/stat`) {
            throw Object.assign(new Error("proc unavailable"), {
              code: "ENOENT",
            });
          }
          return await realReadFile(targetPath, options);
        });

      try {
        await expect(
          lockInternals.acquireStaleCleanupGate(lockPath, id),
        ).resolves.toBeNull();
        await expect(fs.access(gatePath)).resolves.toBeUndefined();
      } finally {
        readFileSpy.mockRestore();
      }
    });
  });

  it("reclaims an expired cleanup gate after detecting PID reuse", async (context) => {
    await withTempPmPath(async ({ pmPath }) => {
      const currentIdentity = await lockInternals.readProcessStartIdentity(
        process.pid,
      );
      if (currentIdentity === null) {
        context.skip("host does not expose process start identity");
      }
      const id = "pm-lock-stale-cleanup-reused-pid";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({
          pid: process.pid,
          token: "abandoned-owner",
          process_start_identity: String(BigInt(currentIdentity) + 1n),
        })}\n`,
        "utf8",
      );
      const orphanedAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);

      const release = await lockInternals.acquireStaleCleanupGate(lockPath, id);
      expect(release).not.toBeNull();
      await release?.();
      await expect(fs.access(gatePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  });

  it("reclaims the gate of an ended owner whose start this host could not read", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-start-unreadable";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(path.dirname(lockPath), { recursive: true });
      const realReadFile = fs.readFile.bind(fs);
      const readFileSpy = vi.spyOn(fs, "readFile").mockImplementation(async (targetPath, options) => {
        if (String(targetPath) === `/proc/${process.pid}/stat`) throw Object.assign(new Error("proc unavailable"), { code: "ENOENT" });
        return await realReadFile(targetPath, options);
      });
      // Its owner crashes here: the gate is never released.
      expect(await lockInternals.acquireStaleCleanupGate(lockPath, id)).not.toBeNull();
      readFileSpy.mockRestore();
      const host = await readHostIdentity();
      expect(JSON.parse(await fs.readFile(`${gatePath}/owner.json`, "utf8"))).toEqual({ pid: process.pid, ...(host === null ? {} : { host_identity: host }), token: expect.any(String) });
      const orphanedAt = new Date(Date.now() - 2 * 60 * 60_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);
      const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("gone"), { code: "ESRCH" });
      });
      try {
        const release = await lockInternals.acquireStaleCleanupGate(lockPath, id);
        expect(release).not.toBeNull();
        await release?.();
      } finally {
        killSpy.mockRestore();
      }
    });
  });

  it("retains old live legacy owners without process identity", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-legacy-max-age";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({ pid: process.pid, token: "legacy-owner" })}\n`,
        "utf8",
      );
      const orphanedAt = new Date(Date.now() - 2 * 60 * 60_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);

      const release = await lockInternals.acquireStaleCleanupGate(lockPath, id);
      expect(release).toBeNull();
      expect(JSON.parse(await fs.readFile(`${gatePath}/owner.json`, "utf8"))).toEqual({
        pid: process.pid, token: "legacy-owner",
      });
    });
  });

  it("parses Linux process start identities and fails closed on absent processes", async () => {
    expect(
      lockInternals.parseLinuxProcessStartIdentity("missing close paren"),
    ).toBeNull();
    expect(
      lockInternals.parseLinuxProcessStartIdentity(
        `123 (node worker) ${["S", ...Array(18).fill("0"), "4242"].join(" ")}`,
      ),
    ).toBe("4242");
    expect(
      lockInternals.parseLinuxProcessStartIdentity("123 (node) S too-short"),
    ).toBeNull();
    await expect(
      lockInternals.readProcessStartIdentity(Number.MAX_SAFE_INTEGER),
    ).resolves.toBeNull();
  });

  it("rejects invalid process identifiers without probing the process group", async () => {
    const killSpy = vi.spyOn(process, "kill");
    try {
      for (const pid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        await expect(isProcessIdentityAlive({ pid }, 0, 60_000)).resolves.toBe(
          false,
        );
      }
      expect(killSpy).not.toHaveBeenCalled();
    } finally {
      killSpy.mockRestore();
    }
  });

  it("treats permission-denied process probes as live stale cleanup owners", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-eperm-owner";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({ pid: 1234, token: "protected-owner" })}\n`,
        "utf8",
      );
      const orphanedAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);
      const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("permission denied"), { code: "EPERM" });
      });

      try {
        await expect(
          lockInternals.acquireStaleCleanupGate(lockPath, id),
        ).resolves.toBeNull();
        await expect(fs.access(gatePath)).resolves.toBeUndefined();
      } finally {
        killSpy.mockRestore();
      }
    });
  });

  it("recovers an expired stale cleanup gate owned by a dead process", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-dead-owner";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({ pid: 1234, token: "dead-owner" })}\n`,
        "utf8",
      );
      const orphanedAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);
      const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("missing process"), { code: "ESRCH" });
      });

      try {
        const release = await lockInternals.acquireStaleCleanupGate(
          lockPath,
          id,
        );
        if (release === null) {
          throw new Error("expected stale cleanup gate release");
        }
        await release();
        await expect(fs.access(gatePath)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        killSpy.mockRestore();
      }
    });
  });

  it("ignores invalid owner metadata when recovering an expired stale cleanup gate", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-invalid-owner";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      await fs.writeFile(`${gatePath}/owner.json`, "not json\n", "utf8");
      const orphanedAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);

      const release = await lockInternals.acquireStaleCleanupGate(lockPath, id);
      if (release === null) {
        throw new Error("expected stale cleanup gate release");
      }
      await release();
      await expect(fs.access(gatePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  });

  it("ignores malformed owner shapes when recovering expired stale cleanup gates", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const shapeCases = [
        { id: "pm-lock-stale-cleanup-owner-array", rawOwner: "[]\n" },
        {
          id: "pm-lock-stale-cleanup-owner-fields",
          rawOwner: '{"pid":0,"token":""}\n',
        },
        {
          id: "pm-lock-stale-cleanup-owner-process-identity",
          rawOwner: '{"pid":1,"token":"valid","process_start_identity":42}\n',
        },
        {
          id: "pm-lock-stale-cleanup-owner-nondigit-identity",
          rawOwner:
            '{"pid":1,"token":"valid","process_start_identity":"12-old"}\n',
        },
      ];
      for (const { id, rawOwner } of shapeCases) {
        const lockPath = getLockPath(pmPath, id);
        const gatePath = `${lockPath}.stale-cleanup`;
        await fs.mkdir(gatePath);
        await fs.writeFile(`${gatePath}/owner.json`, rawOwner, "utf8");
        const orphanedAt = new Date(Date.now() - 20_000);
        await fs.utimes(gatePath, orphanedAt, orphanedAt);

        const release = await lockInternals.acquireStaleCleanupGate(
          lockPath,
          id,
        );
        if (release === null) {
          throw new Error("expected stale cleanup gate release");
        }
        await release();
        await expect(fs.access(gatePath)).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    });
  });

  it("does not release a stale cleanup gate recreated by another owner", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-release-token";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      const release = await lockInternals.acquireStaleCleanupGate(lockPath, id);
      if (release === null) {
        throw new Error("expected stale cleanup gate release");
      }
      await fs.rm(gatePath, { recursive: true, force: true });
      await fs.mkdir(gatePath);
      await fs.writeFile(
        `${gatePath}/owner.json`,
        `${JSON.stringify({ pid: process.pid, token: "new-owner" })}\n`,
        "utf8",
      );

      await release();

      await expect(fs.access(gatePath)).resolves.toBeUndefined();
      await fs.rm(gatePath, { recursive: true, force: true });
    });
  });

  it("does not release a stale cleanup gate when owner metadata cannot be read", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-release-missing-owner";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      const release = await lockInternals.acquireStaleCleanupGate(lockPath, id);
      if (release === null) {
        throw new Error("expected stale cleanup gate release");
      }
      await fs.rm(`${gatePath}/owner.json`, { force: true });

      await release();

      await expect(fs.access(gatePath)).resolves.toBeUndefined();
      await fs.rm(gatePath, { recursive: true, force: true });
    });
  });

  it("does not let an old release remove a replacement gate before owner metadata is written", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-release-replacement-window";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      const release = await lockInternals.acquireStaleCleanupGate(lockPath, id);
      if (release === null) {
        throw new Error("expected stale cleanup gate release");
      }
      await fs.rm(gatePath, { recursive: true, force: true });
      await fs.mkdir(gatePath);

      await release();

      await expect(fs.access(gatePath)).resolves.toBeUndefined();
      await fs.rm(gatePath, { recursive: true, force: true });
    });
  });

  it("treats stale cleanup gate release failures as best-effort cleanup", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-release-fail";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      const release = await lockInternals.acquireStaleCleanupGate(lockPath, id);
      if (release === null) {
        throw new Error("expected stale cleanup gate release");
      }
      // Gate cleanup removes the owner file, then the gate directory: refuse the first step.
      const ownerPath = path.join(gatePath, "owner.json");
      const realUnlink = fs.unlink.bind(fs);
      const unlinkSpy = vi
        .spyOn(fs, "unlink")
        .mockImplementation(async (targetPath) => {
          if (targetsLockPath(targetPath, ownerPath)) {
            throw Object.assign(new Error("release denied"), {
              code: "EACCES",
            });
          }
          await realUnlink(targetPath);
        });

      try {
        await expect(release()).resolves.toBeUndefined();
        expect(
          unlinkSpy.mock.calls.some(([targetPath]) => targetsLockPath(targetPath, ownerPath)),
        ).toBe(true);
        // The refused removal leaves the gate in place for expiry.
        await expect(fs.readdir(gatePath)).resolves.toEqual(["owner.json"]);
      } finally {
        unlinkSpy.mockRestore();
        await fs.rm(gatePath, { recursive: true, force: true });
      }
    });
  });

  it("cleans up and reports the file error when the stale cleanup owner write fails", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-owner-write-fail";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      const ownerPath = path.join(gatePath, "owner.json");
      const realWriteFile = fs.writeFile;
      const writeFileSpy = vi
        .spyOn(fs, "writeFile")
        .mockImplementation(async (targetPath, data, options) => {
          if (String(targetPath) === ownerPath) {
            throw Object.assign(new Error("owner denied"), { code: "EACCES" });
          }
          await realWriteFile(targetPath, data, options);
        });

      try {
        await expect(
          lockInternals.acquireStaleCleanupGate(lockPath, id),
        ).rejects.toMatchObject({ code: "EACCES" });
        await expect(fs.access(gatePath)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        writeFileSpy.mockRestore();
      }
    });
  });

  it("acquires stale cleanup when a raced gate disappears before stat", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-disappeared";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      const realMkdir = fs.mkdir;
      let gateMkdirAttempts = 0;
      const mkdirSpy = vi
        .spyOn(fs, "mkdir")
        .mockImplementation(async (targetPath, options) => {
          if (targetsLockPath(targetPath, gatePath)) {
            gateMkdirAttempts += 1;
            if (gateMkdirAttempts === 1) {
              throw Object.assign(new Error("cleanup raced"), {
                code: "EEXIST",
              });
            }
          }
          await realMkdir(targetPath, options);
        });
      // The expired-gate check inspects the gate with lstat; only its first
      // inspection fails, so the new gate's identity capture still runs.
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      let gateInspected = false;
      const statSpy = vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        if (!gateInspected && targetsLockPath(args[0] as string, gatePath)) {
          gateInspected = true;
          throw Object.assign(new Error("cleanup gone"), { code: "ENOENT" });
        }
        return realLstat(...args);
      }) as never);

      try {
        const release = await lockInternals.acquireStaleCleanupGate(
          lockPath,
          id,
        );
        expect(gateMkdirAttempts).toBe(2);
        if (release === null) {
          throw new Error("expected stale cleanup gate release");
        }
        await release();
      } finally {
        mkdirSpy.mockRestore();
        statSpy.mockRestore();
      }
    });
  });

  it("keeps stale cleanup busy when gate stat fails unexpectedly", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-stat-fail";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      const realMkdir = fs.mkdir;
      const mkdirSpy = vi
        .spyOn(fs, "mkdir")
        .mockImplementation(async (targetPath, options) => {
          if (targetsLockPath(targetPath, gatePath)) {
            throw Object.assign(new Error("cleanup busy"), { code: "EEXIST" });
          }
          await realMkdir(targetPath, options);
        });
      const realLstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      const statSpy = vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        if (targetsLockPath(args[0] as string, gatePath)) {
          throw Object.assign(new Error("stat denied"), { code: "EACCES" });
        }
        return realLstat(...args);
      }) as never);

      try {
        await expect(
          lockInternals.acquireStaleCleanupGate(lockPath, id),
        ).resolves.toBeNull();
      } finally {
        mkdirSpy.mockRestore();
        statSpy.mockRestore();
      }
    });
  });

  it("keeps stale cleanup busy when an expired gate cannot be removed", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-remove-fail";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      const orphanedAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);
      const realRmdir = fs.rmdir;
      const rmSpy = vi
        .spyOn(fs, "rmdir")
        .mockImplementation(async (targetPath, options) => {
          if (targetsLockPath(targetPath, gatePath)) {
            throw Object.assign(new Error("remove denied"), { code: "EPERM" });
          }
          await realRmdir(targetPath, options);
        });

      try {
        await expect(
          lockInternals.acquireStaleCleanupGate(lockPath, id),
        ).resolves.toBeNull();
      } finally {
        rmSpy.mockRestore();
        await fs.rm(gatePath, { recursive: true, force: true });
      }
    });
  });

  it("keeps stale cleanup busy when another process recreates an expired gate first", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-recreated";
      const lockPath = getLockPath(pmPath, id);
      const gatePath = `${lockPath}.stale-cleanup`;
      await fs.mkdir(gatePath);
      const orphanedAt = new Date(Date.now() - 20_000);
      await fs.utimes(gatePath, orphanedAt, orphanedAt);
      let gateMkdirAttempts = 0;
      const realMkdir = fs.mkdir;
      const mkdirSpy = vi
        .spyOn(fs, "mkdir")
        .mockImplementation(async (targetPath, options) => {
          if (targetsLockPath(targetPath, gatePath)) {
            gateMkdirAttempts += 1;
            throw Object.assign(new Error("cleanup busy"), { code: "EEXIST" });
          }
          await realMkdir(targetPath, options);
        });

      try {
        await expect(
          lockInternals.acquireStaleCleanupGate(lockPath, id),
        ).resolves.toBeNull();
        expect(gateMkdirAttempts).toBe(2);
        await expect(fs.access(gatePath)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        mkdirSpy.mockRestore();
      }
    });
  });

  it("reports the file error when the gate of a stale lock cannot be created", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-gate-failure";
      const lockPath = getLockPath(pmPath, id);
      const fallbackLockInfo = {
        info: {
          id,
          pid: 1,
          owner: "fallback-owner",
          created_at: STALE_TS,
          ttl_seconds: 60,
        },
        warnings: [],
      };
      const realMkdir = fs.mkdir;
      const mkdirSpy = vi
        .spyOn(fs, "mkdir")
        .mockImplementation(async (targetPath, options) => {
          if (targetsLockPath(targetPath, `${lockPath}.stale-cleanup`)) {
            throw Object.assign(new Error("read-only file system"), {
              code: "EROFS",
            });
          }
          await realMkdir(targetPath, options);
        });

      try {
        await expect(
          lockInternals.removeConfirmedStaleLock({
            directory: await unboundLockDirectory(lockPath, id),
            lockPath,
            id,
            ttlSeconds: 60,
            force: true,
            forceRequiredForStaleLock: false,
            staleRemovals: 0,
            waitBudgetMs: 10,
            startedAtMs: performance.now(),
            fallbackLockInfo,
          }),
        ).rejects.toMatchObject({ code: "EROFS" });
      } finally {
        mkdirSpy.mockRestore();
      }
    });
  });

  it("retries create when stale cleanup finds the lock already gone", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-gone";
      const lockPath = getLockPath(pmPath, id);
      const fallbackLockInfo = {
        info: {
          id,
          pid: 1,
          owner: "fallback-owner",
          created_at: STALE_TS,
          ttl_seconds: 60,
        },
        warnings: [],
      };

      await expect(
        lockInternals.removeConfirmedStaleLock({
          directory: await unboundLockDirectory(lockPath, id),
          lockPath,
          id,
          ttlSeconds: 60,
          force: true,
          forceRequiredForStaleLock: false,
          staleRemovals: 0,
          waitBudgetMs: 10,
          startedAtMs: performance.now(),
          fallbackLockInfo,
        }),
      ).resolves.toEqual({
        lockInfo: { info: null, warnings: [] },
        shouldRetryCreate: true,
        staleRemovalCounted: false,
      });
    });
  });

  it("keeps a refreshed lock discovered during stale cleanup", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-refresh";
      const lockPath = getLockPath(pmPath, id);
      const freshLockInfo = {
        id,
        pid: process.pid,
        owner: "fresh-owner",
        created_at: new Date().toISOString(),
        ttl_seconds: 60,
      };
      await fs.writeFile(
        lockPath,
        `${JSON.stringify(freshLockInfo, null, 2)}\n`,
        "utf8",
      );

      const result = await lockInternals.removeConfirmedStaleLock({
        directory: await unboundLockDirectory(lockPath, id),
        lockPath,
        id,
        ttlSeconds: 60,
        force: true,
        forceRequiredForStaleLock: false,
        staleRemovals: 0,
        waitBudgetMs: 10,
        startedAtMs: performance.now(),
        fallbackLockInfo: {
          info: {
            id,
            pid: 1,
            owner: "fallback-owner",
            created_at: STALE_TS,
            ttl_seconds: 60,
          },
          warnings: [],
        },
      });

      expect(result).toEqual({
        lockInfo: { info: freshLockInfo, warnings: [] },
        shouldRetryCreate: false,
        staleRemovalCounted: false,
      });
    });
  });

  it("reports a conflict after exhausting stale cleanup retries", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-exhausted";
      const lockPath = getLockPath(pmPath, id);
      const fallbackLockInfo = {
        info: {
          id,
          pid: 1,
          owner: "fallback-owner",
          created_at: STALE_TS,
          ttl_seconds: 60,
        },
        warnings: [],
      };
      await fs.writeFile(
        lockPath,
        `${JSON.stringify(fallbackLockInfo.info, null, 2)}\n`,
        "utf8",
      );

      await expect(
        lockInternals.removeConfirmedStaleLock({
          directory: await unboundLockDirectory(lockPath, id),
          lockPath,
          id,
          ttlSeconds: 60,
          force: true,
          forceRequiredForStaleLock: false,
          staleRemovals: 3,
          waitBudgetMs: 10,
          startedAtMs: performance.now() - 25,
          fallbackLockInfo,
        }),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.CONFLICT,
        context: {
          code: "lock_conflict",
          recovery: {
            retry_after_ms: 250,
          },
        },
      });
    });
  });

  it("serializes stale cleanup so contenders cannot delete a fresh replacement lock", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const id = "pm-lock-stale-cleanup-race";
      const lockPath = getLockPath(pmPath, id);
      await fs.writeFile(
        lockPath,
        `${JSON.stringify({ id, pid: 1, owner: "stale-owner", created_at: STALE_TS, ttl_seconds: 60 }, null, 2)}\n`,
        "utf8",
      );

      const realUnlink = fs.unlink;
      let releaseFirstUnlink = (): void => {};
      const firstUnlinkStarted = new Promise<void>((resolve) => {
        const allowFirstUnlink = new Promise<void>((allow) => {
          releaseFirstUnlink = allow;
        });
        const unlinkSpy = vi
          .spyOn(fs, "unlink")
          .mockImplementation(async (targetPath) => {
            if (targetsLockPath(targetPath, lockPath)) {
              unlinkSpy.mockRestore();
              resolve();
              await allowFirstUnlink;
            }
            await realUnlink(targetPath);
          });
      });

      const firstAcquire = acquireLock(
        pmPath,
        id,
        60,
        "owner-a",
        true,
        false,
        100,
      );
      await firstUnlinkStarted;
      const secondAcquire = acquireLock(
        pmPath,
        id,
        60,
        "owner-b",
        true,
        false,
        5,
      );
      releaseFirstUnlink();

      const outcomes = await Promise.allSettled([firstAcquire, secondAcquire]);
      const fulfilled = outcomes.filter(
        (outcome): outcome is PromiseFulfilledResult<() => Promise<void>> =>
          outcome.status === "fulfilled",
      );
      const rejected = outcomes.filter(
        (outcome): outcome is PromiseRejectedResult =>
          outcome.status === "rejected",
      );
      const fulfilledIndex = outcomes.findIndex(
        (outcome) => outcome.status === "fulfilled",
      );
      const expectedOwner = fulfilledIndex === 0 ? "owner-a" : "owner-b";
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toMatchObject({
        exitCode: EXIT_CODE.CONFLICT,
      });

      const lockInfo = JSON.parse(await fs.readFile(lockPath, "utf8")) as {
        owner: string;
      };
      expect(lockInfo.owner).toBe(expectedOwner);
      await fulfilled[0]?.value();
    });
  });

  describe("lock_acquire service override", () => {
    it("uses an override that returns a release function and never writes a lock file", async () => {
      await withTempPmPath(async ({ pmPath }) => {
        const id = "pm-lock-override-fn";
        let released = false;
        const lockReleaseCalls: unknown[] = [];
        setActiveExtensionServices({
          overrides: [
            {
              layer: "project",
              name: "lock-acquire-fn",
              service: "lock_acquire",
              run: () => () => {
                released = true;
              },
            },
            {
              layer: "project",
              name: "lock-release-observer",
              service: "lock_release",
              run: (context) => {
                lockReleaseCalls.push(context.payload);
                return { ok: true };
              },
            },
          ],
        });

        const release = await acquireLock(
          pmPath,
          id,
          60,
          "owner-override",
          false,
        );
        // The override fully handled acquisition — no lock file should exist.
        await expect(fs.access(getLockPath(pmPath, id))).rejects.toMatchObject({
          code: "ENOENT",
        });

        await release();
        expect(released).toBe(true);
        expect(lockReleaseCalls).toHaveLength(1);
      });
    });

    it("uses an override that returns an object exposing a release method", async () => {
      await withTempPmPath(async ({ pmPath }) => {
        const id = "pm-lock-override-obj";
        let released = false;
        setActiveExtensionServices({
          overrides: [
            {
              layer: "project",
              name: "lock-acquire-obj",
              service: "lock_acquire",
              run: () => ({
                release: async () => {
                  released = true;
                },
              }),
            },
          ],
        });

        const release = await acquireLock(
          pmPath,
          id,
          60,
          "owner-override",
          false,
        );
        await expect(fs.access(getLockPath(pmPath, id))).rejects.toMatchObject({
          code: "ENOENT",
        });
        await release();
        expect(released).toBe(true);
      });
    });

    it("falls back to file-based locking when the override is handled but exposes no release", async () => {
      await withTempPmPath(async ({ pmPath }) => {
        const id = "pm-lock-override-no-release";
        setActiveExtensionServices({
          overrides: [
            {
              layer: "project",
              name: "lock-acquire-noop",
              service: "lock_acquire",
              // Object without a callable `release` function → neither release shape matches,
              // so acquireLock proceeds to write a real lock file.
              run: () => ({ release: "not-callable" }),
            },
          ],
        });

        const release = await acquireLock(
          pmPath,
          id,
          60,
          "owner-override",
          false,
        );
        // The real file-based lock path ran, so the lock file exists.
        await expect(
          fs.access(getLockPath(pmPath, id)),
        ).resolves.toBeUndefined();
        await release();
        await expect(fs.access(getLockPath(pmPath, id))).rejects.toMatchObject({
          code: "ENOENT",
        });
      });
    });

    it("falls back to file-based locking when a handled override returns null", async () => {
      await withTempPmPath(async ({ pmPath }) => {
        const id = "pm-lock-override-null";
        setActiveExtensionServices({
          overrides: [
            {
              layer: "project",
              name: "lock-acquire-null",
              service: "lock_acquire",
              run: () => null,
            },
          ],
        });

        const release = await acquireLock(
          pmPath,
          id,
          60,
          "owner-override",
          false,
        );
        await expect(
          fs.access(getLockPath(pmPath, id)),
        ).resolves.toBeUndefined();
        await release();
        await expect(fs.access(getLockPath(pmPath, id))).rejects.toMatchObject({
          code: "ENOENT",
        });
      });
    });
  });
});
