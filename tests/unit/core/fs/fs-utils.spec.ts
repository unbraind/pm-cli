import * as fs from "node:fs/promises";
import path from "node:path";
import type * as FsPromises from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  appendLineAtomic,
  ensureDir,
  isFileAbsentError,
  isFileMissingError,
  isSameFile,
  pathExists,
  readFileIfExists,
  removeFileIfExists,
  transactionPreviewNonRegularFileError,
  writeFileAtomic,
} from "../../../../src/core/fs/fs-utils.js";
import { withTempDir } from "../../../helpers/temp.js";

describe("core/fs/fs-utils", () => {
  it.each([
    { entry: undefined, area: "tracker_storage" },
    { entry: "", area: "tracker_storage" },
    { entry: "/private/tracker/schema/fields.json", area: "tracker_storage" },
    { entry: "C:\\private\\fields.json", area: "tracker_storage" },
    { entry: "../outside", area: "tracker_storage" },
    { entry: "schema/../outside", area: "tracker_storage" },
    { entry: "schema/unsafe\nname", area: "schema" },
    { entry: `schema/${"x".repeat(170)}`, area: "schema" },
    { entry: "schema//fields.json", area: "schema" },
    { entry: "schema/./fields.json", area: "schema" },
    { entry: "settings.json", area: "settings", relative: "settings.json" },
    { entry: path.join("runtime", "session.json"), area: "runtime", relative: "runtime/session.json" },
    { entry: "history/pm-test.jsonl", area: "history", relative: "history/pm-test.jsonl" },
    { entry: "transactions/sdk/preview.json", area: "transactions", relative: "transactions/sdk/preview.json" },
    { entry: "schema/fields.json", area: "schema", relative: "schema/fields.json" },
    { entry: "constructor/entry", area: "tracker_storage", relative: "constructor/entry" },
  ])("bounds preview refusal diagnostics for $entry", ({ entry, area, relative }) => {
    const error = transactionPreviewNonRegularFileError(entry);
    expect(error).toMatchObject({ code: "transaction_preview_non_regular_file", exitCode: 2, context: { preview_storage: { storage_area: area, entry_redacted: relative === undefined } } });
    if (relative === undefined) expect(error.context.preview_storage).not.toHaveProperty("relative_entry");
    else expect(error.context.preview_storage?.relative_entry).toBe(relative);
    if (entry && relative === undefined) expect([error.message, JSON.stringify(error), ...(error.context.nextSteps ?? [])].join("\n")).not.toContain(entry);
    expect(error.context.nextSteps).toEqual(expect.arrayContaining([expect.stringContaining("do not follow link targets")]));
  });

  it("tells whether two paths name one file", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const [file, second, other, missing] = ["file", "second", "other", "missing"].map((name) => path.join(tempDir, name)) as [string, string, string, string];
      await fs.writeFile(file, "same");
      await fs.link(file, second);
      await fs.writeFile(other, "same");
      expect(await Promise.all([[file, file], [file, second], [file, other], [file, missing], [missing, file], [missing, missing]].map(([left, right]) => isSameFile(left!, right!)))).toEqual([true, true, false, false, false, false]);
    });
  });

  it("creates directories and resolves path existence", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const nestedDir = path.join(tempDir, "a", "b", "c");
      const missingPath = path.join(tempDir, "missing.txt");

      await ensureDir(nestedDir);

      expect(await pathExists(nestedDir)).toBe(true);
      expect(await pathExists(missingPath)).toBe(false);
    });
  });

  it("returns nullable file reads and rethrows non-ENOENT read errors", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "item.txt");
      const missingPath = path.join(tempDir, "missing.txt");
      const directoryPath = path.join(tempDir, "dir");

      await fs.writeFile(filePath, "hello", "utf8");
      await ensureDir(directoryPath);

      expect(await readFileIfExists(filePath)).toBe("hello");
      expect(await readFileIfExists(missingPath)).toBeNull();

      try {
        await readFileIfExists(directoryPath);
        throw new Error("Expected readFileIfExists to throw for non-ENOENT errors.");
      } catch (error: unknown) {
        expect((error as NodeJS.ErrnoException).code).not.toBe("ENOENT");
      }
    });
  });

  it("treats ENOENT and ENOTDIR alike as file absence and nothing else", () => {
    expect(isFileAbsentError({ code: "ENOENT" })).toBe(true);
    expect(isFileAbsentError({ code: "ENOTDIR" })).toBe(true);
    expect(isFileAbsentError({ code: "EACCES" })).toBe(false);
    expect(isFileAbsentError(new Error("no code"))).toBe(false);
    expect(isFileAbsentError(null)).toBe(false);
    expect(isFileMissingError({ code: "ENOENT" })).toBe(true);
    expect(isFileMissingError({ code: "ENOTDIR" })).toBe(false);
  });

  it("reads an optional file under a non-directory ancestor as absent", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "regular.txt");
      await fs.writeFile(filePath, "hello", "utf8");
      // The ancestor is a regular file, so the target cannot exist: the same
      // answer as ENOENT, reached through ENOTDIR.
      const underFile = path.join(filePath, "settings.json");

      expect(await readFileIfExists(underFile)).toBeNull();
      await expect(removeFileIfExists(underFile)).resolves.toBeUndefined();
    });
  });

  it("writes files atomically and appends newline-terminated lines", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "nested", "history.log");

      await writeFileAtomic(filePath, "first\n");
      expect(await fs.readFile(filePath, "utf8")).toBe("first\n");

      await appendLineAtomic(filePath, "second");
      expect(await fs.readFile(filePath, "utf8")).toBe("first\nsecond\n");

      await writeFileAtomic(filePath, "rewritten");
      expect(await fs.readFile(filePath, "utf8")).toBe("rewritten");

      // An explicit mode creates the replacement with those permission bits.
      const privatePath = path.join(tempDir, "nested", "private.json");
      await writeFileAtomic(privatePath, "{}", { mode: 0o600 });
      expect(await fs.readFile(privatePath, "utf8")).toBe("{}");
      if (process.platform !== "win32") {
        expect((await fs.stat(privatePath)).mode & 0o777).toBe(0o600);
      }
    });
  });

  it("takes a partly written line back only where nobody else can have added one", async () => {
    await withTempDir("pm-append-line-", async (tempDir) => {
      const filePath = path.join(tempDir, "queue.jsonl");
      await fs.writeFile(filePath, "first\n");
      const probe = await fs.open(filePath, "r");
      const handles = Object.getPrototypeOf(probe) as typeof probe;
      await probe.close();
      const full = vi.spyOn(handles, "writeFile").mockImplementation(async function (this: typeof probe, data) {
        await this.write(String(data).slice(0, 3));
        throw new Error("ENOSPC");
      });
      // Windows refuses to shorten a file through a handle that is open for appending only.
      const append = vi.spyOn(handles, "truncate").mockRejectedValue(Object.assign(new Error("operation not permitted"), { code: "EPERM" }));
      await expect(appendLineAtomic(filePath, "second", { isOnlyWriter: true })).rejects.toThrow("ENOSPC");
      append.mockRestore();
      expect(await fs.readFile(filePath, "utf8")).toBe("first\n");
      await expect(appendLineAtomic(filePath, "second")).rejects.toThrow("ENOSPC");
      expect(await fs.readFile(filePath, "utf8")).toBe("first\nsec");
      full.mockRestore();
    });
  });

  it("removes a partially written temporary file when the write itself fails", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "summary.json");
      const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      try {
        vi.resetModules();
        vi.doMock("node:fs/promises", async () => {
          const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
          return {
            ...actual,
            // The temporary file is created and partly written, then the disk fills.
            writeFile: async (target: Parameters<typeof actual.writeFile>[0]) => {
              await actual.writeFile(target, "partial");
              throw full;
            },
          };
        });
        const reloadedModule = await import("../../../../src/core/fs/fs-utils.js");
        await expect(reloadedModule.writeFileAtomic(filePath, "contents")).rejects.toBe(full);
        expect(await fs.readdir(tempDir)).toEqual([]);
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.resetModules();
      }
    });
  });

  it("rethrows the write failure when the temporary file was never created", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const missingParent = path.join(tempDir, "absent", "summary.json");
      await expect(writeFileAtomic(missingParent, "contents", { createParentDirectories: false })).rejects.toMatchObject({ code: "ENOENT" });
      expect(await fs.readdir(tempDir)).toEqual([]);
    });
  });

  it("keeps atomic temp files beside the target using platform path semantics", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "nested folder", "pm-win-path.toon");
      const writeFilePaths: Array<Parameters<typeof fs.writeFile>[0]> = [];
      try {
        vi.resetModules();
        vi.doMock("node:fs/promises", async () => {
          const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
          return {
            ...actual,
            writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
              writeFilePaths.push(args[0]);
              return actual.writeFile(...args);
            },
          };
        });
        const reloadedModule = await import("../../../../src/core/fs/fs-utils.js");
        await reloadedModule.writeFileAtomic(filePath, "contents");

        const tempFilePath = writeFilePaths[0];
        expect(typeof tempFilePath).toBe("string");
        expect(path.dirname(tempFilePath as string)).toBe(path.dirname(filePath));
        expect(await fs.readFile(filePath, "utf8")).toBe("contents");
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.resetModules();
      }
    });
  });

  it("falls back to copy/unlink when rename fails with EXDEV", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "cross-device.txt");
      await fs.writeFile(filePath, "before", "utf8");
      try {
        const copyFileMock = vi.fn(async (...args: [string, string]) => {
          const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
          return actual.copyFile(...args);
        });
        const unlinkMock = vi.fn(async (...args: [string]) => {
          const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
          return actual.unlink(...args);
        });
        vi.resetModules();
        vi.doMock("node:fs/promises", async () => {
          const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
          return {
            ...actual,
            rename: async () => {
              const crossDevice = new Error("cross-device") as NodeJS.ErrnoException;
              crossDevice.code = "EXDEV";
              throw crossDevice;
            },
            copyFile: copyFileMock,
            unlink: unlinkMock,
          };
        });
        const reloadedModule = await import("../../../../src/core/fs/fs-utils.js");
        await reloadedModule.writeFileAtomic(filePath, "after");
        expect(await fs.readFile(filePath, "utf8")).toBe("after");
        expect(copyFileMock).toHaveBeenCalledTimes(1);
        expect(unlinkMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.resetModules();
      }
    });
  });

  it("retries transient Windows rename failures during atomic replacement", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "windows-rename-retry.txt");
      await fs.writeFile(filePath, "before", "utf8");
      const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
      try {
        Object.defineProperty(process, "platform", { value: "win32" });
        const actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
        const renameMock = vi
          .fn<typeof actual.rename>()
          .mockImplementationOnce(async () => {
            const transient = new Error("permission denied") as NodeJS.ErrnoException;
            transient.code = "EPERM";
            throw transient;
          })
          .mockImplementation(async (...args: Parameters<typeof actual.rename>) => actual.rename(...args));
        vi.resetModules();
        vi.doMock("node:fs/promises", async () => ({
          ...actual,
          rename: renameMock,
        }));
        const reloadedModule = await import("../../../../src/core/fs/fs-utils.js");
        await reloadedModule.writeFileAtomic(filePath, "after");

        expect(await fs.readFile(filePath, "utf8")).toBe("after");
        expect(renameMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.resetModules();
        if (descriptor) {
          Object.defineProperty(process, "platform", descriptor);
        }
      }
    });
  });

  it("throws the last Windows rename retry failure after cleanup", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "windows-rename-exhausted.txt");
      await fs.writeFile(filePath, "before", "utf8");
      const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
      try {
        Object.defineProperty(process, "platform", { value: "win32" });
        const actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
        const transient = new Error("resource busy") as NodeJS.ErrnoException;
        transient.code = "EBUSY";
        const retryFailure = new Error("still busy") as NodeJS.ErrnoException;
        retryFailure.code = "EBUSY";
        const renameMock = vi
          .fn<typeof actual.rename>()
          .mockRejectedValueOnce(transient)
          .mockRejectedValue(retryFailure);
        const unlinkMock = vi.fn<typeof actual.unlink>().mockImplementation(async (...args) => actual.unlink(...args));
        vi.resetModules();
        vi.doMock("node:fs/promises", async () => ({
          ...actual,
          rename: renameMock,
          unlink: unlinkMock,
        }));
        const reloadedModule = await import("../../../../src/core/fs/fs-utils.js");
        await expect(reloadedModule.writeFileAtomic(filePath, "after")).rejects.toBe(retryFailure);

        expect(await fs.readFile(filePath, "utf8")).toBe("before");
        expect(renameMock).toHaveBeenCalledTimes(5);
        expect(unlinkMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.resetModules();
        if (descriptor) {
          Object.defineProperty(process, "platform", descriptor);
        }
      }
    });
  });

  it("stops Windows rename retries after a non-transient retry failure", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "windows-rename-non-transient.txt");
      await fs.writeFile(filePath, "before", "utf8");
      const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
      try {
        Object.defineProperty(process, "platform", { value: "win32" });
        const actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
        const transient = new Error("permission denied") as NodeJS.ErrnoException;
        transient.code = "EPERM";
        const nonTransient = new Error("access denied") as NodeJS.ErrnoException;
        nonTransient.code = "EACCES";
        const cleanupFailure = new Error("cleanup denied");
        const renameMock = vi
          .fn<typeof actual.rename>()
          .mockRejectedValueOnce(transient)
          .mockRejectedValueOnce(nonTransient);
        const unlinkMock = vi.fn<typeof actual.unlink>().mockRejectedValueOnce(cleanupFailure);
        vi.resetModules();
        vi.doMock("node:fs/promises", async () => ({
          ...actual,
          rename: renameMock,
          unlink: unlinkMock,
        }));
        const reloadedModule = await import("../../../../src/core/fs/fs-utils.js");
        await expect(reloadedModule.writeFileAtomic(filePath, "after")).rejects.toBe(nonTransient);

        expect(await fs.readFile(filePath, "utf8")).toBe("before");
        expect(renameMock).toHaveBeenCalledTimes(2);
        expect(unlinkMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.resetModules();
        if (descriptor) {
          Object.defineProperty(process, "platform", descriptor);
        }
      }
    });
  });

  it("removes files safely while preserving non-ENOENT unlink errors", async () => {
    await withTempDir("pm-cli-fs-utils-", async (tempDir) => {
      const filePath = path.join(tempDir, "remove-me.txt");
      const missingPath = path.join(tempDir, "missing.txt");
      const directoryPath = path.join(tempDir, "dir");

      await fs.writeFile(filePath, "temp", "utf8");
      await removeFileIfExists(filePath);
      expect(await pathExists(filePath)).toBe(false);

      await removeFileIfExists(missingPath);
      await ensureDir(directoryPath);

      try {
        await removeFileIfExists(directoryPath);
        throw new Error("Expected removeFileIfExists to throw for non-ENOENT errors.");
      } catch (error: unknown) {
        expect((error as NodeJS.ErrnoException).code).not.toBe("ENOENT");
      }
    });
  });
});
