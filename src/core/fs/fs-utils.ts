/**
 * @module core/fs/fs-utils
 *
 * Provides filesystem helpers for Fs Utils.
 */
import { isUtf8 } from "node:buffer";
import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";

const WINDOWS_RENAME_RETRY_DELAYS_MS = [10, 25, 50, 100];

/** Implements ensure dir for the public runtime surface of this module. */
export async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

/** True when two paths name one file (a case alias on a case-insensitive filesystem, or a hard link); false once either is gone. */
export async function isSameFile(left: string, right: string): Promise<boolean> {
  const [leftStats, rightStats] = await Promise.allSettled([fs.stat(left), fs.stat(right)]);
  return leftStats.status === "fulfilled" && rightStats.status === "fulfilled" && leftStats.value.dev === rightStats.value.dev && leftStats.value.ino === rightStats.value.ino;
}

/** Implements path exists for the public runtime surface of this module. */
export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Report whether an error means "this file is not there".
 *
 * `ENOENT` is the common case. `ENOTDIR` is the same answer reached from a
 * different direction: a path component is a regular file, so the target
 * cannot exist under it either. Absence-tolerant readers must accept both,
 * otherwise a misdirected root turns a graceful default into an unclassified
 * runtime fault instead of reaching the caller's own root validation.
 */
export function isFileAbsentError(error: unknown): boolean {
  return isFileMissingError(error) || isErrno(error, "ENOTDIR");
}

/** Report an exact missing-entry race while preserving ENOTDIR as structural corruption. */
export function isFileMissingError(error: unknown): boolean {
  return isErrno(error, "ENOENT");
}

/** Implements read file if exists for the public runtime surface of this module. */
export async function readFileIfExists(
  targetPath: string,
): Promise<string | null> {
  try {
    return await fs.readFile(targetPath, "utf8");
  } catch (error: unknown) {
    if (isFileAbsentError(error)) {
      return null;
    }
    throw error;
  }
}

/** Why {@link decodeUtf8File} refuses a file. */
export const INVALID_UTF8_REASON = "the file is not valid UTF-8";

/**
 * Decode a file whose text must be exactly its bytes. One that is not valid
 * UTF-8 is refused, because decoding it would show replacement characters as if
 * the file held them.
 */
export function decodeUtf8File(bytes: Buffer): string {
  if (!isUtf8(bytes)) throw new TypeError(INVALID_UTF8_REASON);
  return bytes.toString("utf8");
}

/**
 * Read an optional file without blocking on a special one: null when it is
 * absent, its UTF-8 text when it is a regular file, and a thrown error for
 * anything else. The open is non-blocking where Node exposes O_NONBLOCK, so a
 * named pipe with no writer fails like a directory instead of stalling the
 * read. Links are followed.
 */
export async function readOptionalRegularFile(targetPath: string): Promise<string | null> {
  let handle: fs.FileHandle;
  try {
    // O_NONBLOCK is undefined on Windows, where the bitwise OR reads it as 0.
    handle = await fs.open(targetPath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error: unknown) {
    if (isFileAbsentError(error)) return null;
    throw error;
  }
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`Not a regular file: ${targetPath}`);
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Read UTF-8 bytes after checking that the opened descriptor is a regular file.
 * Callers validate entries, ancestors and optional-file absence before opening.
 * Where Node exposes O_NOFOLLOW and O_NONBLOCK, the open also requests those
 * platform guards. Windows retains entry and descriptor checks without these
 * POSIX flags. Entries and ancestors must be trusted and stable: these checks
 * do not pin paths or prevent hostile concurrent redirection before a read.
 * @param targetPath Contained file whose ancestors the caller already validated.
 * @param rejectionError Declared refusal when the opened entry is not a regular file.
 */
export async function readRegularFile(targetPath: string, rejectionError: Error): Promise<string> {
  const handle = await fs.open(targetPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw rejectionError;
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}

/**
 * Refuse unsafe preview storage with bounded tracker-relative diagnostics. Entry and
 * opened-descriptor checks share this usage error so SDK callers can repair
 * tracker configuration rather than treating a preserved safety boundary as
 * an unexpected runtime fault. Native filesystem failures retain their codes.
 */
export function transactionPreviewNonRegularFileError(relativePath?: string): PmCliError {
  const relative = relativePath?.replaceAll(path.sep, "/");
  const contained = relative !== undefined && !path.posix.isAbsolute(relative) && !path.win32.isAbsolute(relative) && !relative.split("/").includes("..");
  const first = contained ? relative.split("/")[0] : undefined;
  const areas: Readonly<Record<string, string>> = { "settings.json": "settings", runtime: "runtime", schema: "schema", history: "history", transactions: "transactions" };
  const area = first === undefined ? "tracker_storage" : (Object.hasOwn(areas, first) ? areas[first]! : "tracker_storage");
  const safe = contained && relative.length > 0 && relative.length <= 160 && relative.split("/").every((part) => part !== "." && /^[a-zA-Z0-9_.-]+$/u.test(part));
  const location = safe ? relative : `${area} (entry name redacted)`;
  return new PmCliError(`Transaction preview requires regular files and directories. Inspect ${location} relative to the selected tracker root.`, EXIT_CODE.USAGE, {
    code: "transaction_preview_non_regular_file",
    preview_storage: { storage_area: area, ...(safe ? { relative_entry: relative } : {}), entry_redacted: !safe },
    required: "regular files and directories within the configured tracker storage",
    why: "Preview does not follow linked entries or read special files.",
    nextSteps: [
      `Inspect ${location} within the selected tracker for links, directories used as files, or special files; do not follow link targets.`,
      "Restore the intended regular files and directories, then retry the original dry-run command.",
    ],
  });
}

/** Remove a temporary file; cleanup is best effort, so a failure is ignored. */
async function unlinkQuietly(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch {
    // Best-effort cleanup only.
  }
}

/**
 * Replace a UTF-8 file through a sibling temporary file and atomic rename.
 * Parent directories are created by default. Background consumers can disable
 * that behavior to respect removal of their storage while work is in flight;
 * missing parents then produce the native filesystem error without recreation.
 * `mode` creates the temporary file, and so the result, with those permission
 * bits (subject to the umask), for derived state that must stay private.
 */
export async function writeFileAtomic(
  targetPath: string,
  contents: string | Uint8Array,
  options: { createParentDirectories?: boolean; mode?: number } = {},
): Promise<void> {
  const dirPath = path.dirname(targetPath);
  if (options.createParentDirectories !== false) await ensureDir(dirPath);
  const tempPath = path.join(
    dirPath,
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    await fs.writeFile(tempPath, contents, options.mode === undefined ? "utf8" : { encoding: "utf8", mode: options.mode });
  } catch (error: unknown) {
    // A write that fails after creating the file (ENOSPC, EDQUOT) must not
    // leave a partial temporary file behind.
    await unlinkQuietly(tempPath);
    throw error;
  }
  try {
    await fs.rename(tempPath, targetPath);
  } catch (error: unknown) {
    if (
      process.platform === "win32" &&
      (isErrno(error, "EPERM") || isErrno(error, "EBUSY"))
    ) {
      let lastError = error;
      for (const delayMs of WINDOWS_RENAME_RETRY_DELAYS_MS) {
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
        try {
          await fs.rename(tempPath, targetPath);
          return;
        } catch (retryError: unknown) {
          lastError = retryError;
          if (!isErrno(retryError, "EPERM") && !isErrno(retryError, "EBUSY")) {
            break;
          }
        }
      }
      await unlinkQuietly(tempPath);
      throw lastError;
    }
    if (isErrno(error, "EXDEV")) {
      try {
        await fs.copyFile(tempPath, targetPath);
      } finally {
        await unlinkQuietly(tempPath);
      }
      return;
    }
    await unlinkQuietly(tempPath);
    throw error;
  }
}

/**
 * Append a single newline-terminated line to a file, opened with `O_APPEND`.
 *
 * Concurrency contract: `O_APPEND` makes the seek-to-EOF that precedes each
 * `write(2)` atomic, so independent appenders never overwrite each other's
 * bytes. For the common case the whole `${line}\n` buffer is handed to the
 * kernel in one `write(2)`, which mainstream filesystems (ext4/xfs/apfs) commit
 * atomically under the inode lock — concurrent multi-process appends of small
 * records (e.g. the telemetry and OTLP-span queues) therefore stay
 * line-coherent without an external lock.
 *
 * The guarantee weakens only for a single record large enough that the OS
 * splits it across multiple `write(2)` calls (multi-KiB lines), where another
 * process's append could interleave between fragments. History JSONL — the only
 * caller that can produce large lines — is always written while the per-item
 * store lock is held (see core/store/item-store.ts), so those appends are
 * serialized regardless. Callers writing large records concurrently from
 * multiple processes must hold an equivalent lock.
 */
export async function appendLineAtomic(
  targetPath: string,
  line: string,
  { isOnlyWriter = false }: { isOnlyWriter?: boolean } = {},
): Promise<void> {
  const dirPath = path.dirname(targetPath);
  await ensureDir(dirPath);
  const handle = await fs.open(targetPath, "a");
  try {
    const { size } = await handle.stat();
    await handle.writeFile(`${line}\n`, "utf8").catch(async (error: unknown) => {
      // A disk that fills up can take a part of the line. Where no other writer can have added one, that part is taken back.
      try {
        // By its path, because Windows shortens no file through a handle that is open for appending only.
        if (isOnlyWriter) await fs.truncate(targetPath, size);
      } catch {
        // The error of the write says more than one of the way back.
      }
      throw error;
    });
  } finally {
    await handle.close();
  }
}

/** Implements remove file if exists for the public runtime surface of this module. */
export async function removeFileIfExists(targetPath: string): Promise<void> {
  try {
    await fs.unlink(targetPath);
  } catch (error: unknown) {
    if (!isFileAbsentError(error)) {
      throw error;
    }
  }
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === code
  );
}
