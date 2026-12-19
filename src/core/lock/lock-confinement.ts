/**
 * @module core/lock/lock-confinement
 *
 * Confines tracker locks to the tracker: a lock is only ever created in a real
 * directory under the tracker root, never through a symlinked or swapped
 * component (pm-gh1647). On Linux each acquisition and sweep binds the lock
 * directory it verified to a held descriptor and reaches its entries through
 * procfs, so a later swap of the path cannot redirect them (pm-jd2zim).
 */
import { constants as fsConstants, type BigIntStats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { isFileMissingError } from "../fs/fs-utils.js";
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";

/** Typed refusal code for a lock path that leaves, or could leave, the tracker. */
export const LOCK_PATH_UNSAFE_CODE = "lock_path_unsafe";

/**
 * Device and inode identity of a confined lock directory or lock entry, as
 * exact bigints: numeric stats lose precision above Number.MAX_SAFE_INTEGER
 * (64-bit file ids on NTFS, ReFS and some network filesystems), where two
 * distinct entries could compare equal.
 */
export interface LockEntryIdentity {
  /** Device that holds the entry. */
  readonly dev: bigint;
  /** Inode of the entry on that device. */
  readonly ino: bigint;
}

/** Stable failure classes reported in the `reason` of a lock_path_unsafe refusal. */
export type LockPathUnsafeReason =
  | "lock_path_outside_tracker"
  | "lock_directory_symlink"
  | "lock_directory_not_directory"
  | "lock_entry_symlink"
  | "lock_directory_replaced";

function toPortableRelative(pmRoot: string, target: string): string {
  return path.relative(pmRoot, target).split(path.sep).join("/");
}

function describeLockPathRecovery(
  reason: LockPathUnsafeReason,
  relativeComponent: string,
  residue: boolean,
): string {
  if (reason === "lock_entry_symlink") {
    return `Remove the symlinked lock entry ${relativeComponent} (pm neither follows nor deletes it), then retry the same operation.`;
  }
  if (reason === "lock_directory_replaced") {
    const restore = `Restore ${relativeComponent} as a real directory inside the tracker, then retry the same operation.`;
    if (!residue) return restore;
    return `${restore} The lock file this acquisition created before it refused stays where it was created, because pm never deletes it: details.lock_residue gives its device and inode and, when found, the path that holds it. Remove it there, after checking that its device and inode match, if it is not wanted.`;
  }
  return "Replace the symlinked or replaced lock directory with a real directory inside the tracker (for example: remove the link, then let pm recreate locks/), then retry the same operation.";
}

/**
 * The lock file an acquisition created before it refused (GH-1652): its
 * device and inode, and the absolute path where that inode was found when the
 * refusal was built. The path is omitted when no such entry could be found.
 */
export interface LockCreationResidue {
  /** Absolute path of an entry that held the created inode, when one was found. */
  readonly path?: string;
  /** Device of the created lock file. */
  readonly dev: bigint;
  /** Inode of the created lock file. */
  readonly ino: bigint;
}

/** Build the typed refusal for a lock path that cannot be proven confined. */
export function buildLockPathUnsafeError(params: {
  pmRoot: string;
  lockPath: string;
  id: string;
  reason: LockPathUnsafeReason;
  component?: string;
  residue?: LockCreationResidue;
}): PmCliError {
  const component = params.component ?? path.dirname(params.lockPath);
  const relativeComponent = toPortableRelative(params.pmRoot, component);
  const residue = params.residue;
  return new PmCliError(
    `Refused to acquire lock ${params.id}: ${relativeComponent} is not a real directory inside the tracker (${params.reason}). Locks are never created through a symlinked or replaced lock directory.`,
    EXIT_CODE.CONFLICT,
    {
      // Literal so the generated error-code catalog sees the emitter.
      code: "lock_path_unsafe",
      item_id: params.id,
      reason: params.reason,
      lock_component: relativeComponent,
      required: describeLockPathRecovery(params.reason, relativeComponent, residue !== undefined),
      // Structured diagnostics render whole in --json, text and MCP output
      // and are never sent to telemetry, so the absolute path stays local.
      ...(residue === undefined
        ? {}
        : {
            details: {
              lock_residue: {
                // Decimal strings: 64-bit identities exceed JSON number precision.
                dev: residue.dev.toString(),
                ino: residue.ino.toString(),
                ...(residue.path === undefined ? {} : { path: residue.path }),
              },
            },
          }),
    },
  );
}

function sameIdentity(
  left: LockEntryIdentity,
  right: { dev: bigint; ino: bigint },
): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

/**
 * Verify that every path component between the tracker root and the lock's
 * parent directory is a real directory, never a symlink. Returns the parent's
 * identity. A missing component returns null when `allowMissing` (the caller's
 * own creation or absence handling then applies) and otherwise rethrows the
 * native error. The tracker root itself may be a symlink; confinement is
 * relative to it.
 */
export async function inspectConfinedLockDirectory(
  pmRoot: string,
  lockPath: string,
  id: string,
  allowMissing: false,
): Promise<LockEntryIdentity>;
/** Inspect the lock directory, returning null when a component is missing and absence is allowed. */
export async function inspectConfinedLockDirectory(
  pmRoot: string,
  lockPath: string,
  id: string,
  allowMissing?: boolean,
): Promise<LockEntryIdentity | null>;
/** Shared implementation of both inspectConfinedLockDirectory overloads. */
export async function inspectConfinedLockDirectory(
  pmRoot: string,
  lockPath: string,
  id: string,
  allowMissing = true,
): Promise<LockEntryIdentity | null> {
  const root = path.resolve(pmRoot);
  const directory = path.dirname(path.resolve(lockPath));
  const relative = path.relative(root, directory);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw buildLockPathUnsafeError({
      pmRoot: root,
      lockPath,
      id,
      reason: "lock_path_outside_tracker",
      component: directory,
    });
  }
  let current = root;
  let identity: LockEntryIdentity | null = null;
  for (const segment of relative === "" ? [] : relative.split(path.sep)) {
    current = path.join(current, segment);
    let stats: BigIntStats;
    try {
      stats = await fs.lstat(current, { bigint: true });
    } catch (error: unknown) {
      if (allowMissing && isFileMissingError(error)) return null;
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw buildLockPathUnsafeError({
        pmRoot: root,
        lockPath,
        id,
        reason: "lock_directory_symlink",
        component: current,
      });
    }
    if (!stats.isDirectory()) {
      throw buildLockPathUnsafeError({
        pmRoot: root,
        lockPath,
        id,
        reason: "lock_directory_not_directory",
        component: current,
      });
    }
    identity = { dev: stats.dev, ino: stats.ino };
  }
  if (identity !== null) return identity;
  const rootStats = await fs.stat(root, { bigint: true });
  return { dev: rootStats.dev, ino: rootStats.ino };
}

/** Where Linux exposes a held descriptor as a path that resolves through it. */
const PROC_SELF_FD = "/proc/self/fd";

/**
 * A lock directory the confinement walk verified, for the entry operations of
 * one acquisition attempt or one sweep. When `bound`, a descriptor held on the
 * verified directory stays open and every entry path resolves through it
 * (Linux procfs), so a later swap of the tracker path cannot redirect a read,
 * create or unlink. Unbound directories, on hosts without that binding, use the
 * tracker path, and callers re-walk it with `assertStillConfined` right before
 * each step; a swap in the moment between that walk and the step is the
 * window pathname access cannot close.
 */
export interface ConfinedLockDirectory {
  /** Tracker path of the directory, for messages, hooks and receipts. */
  readonly path: string;
  /** Device and inode the confinement walk proved. */
  readonly identity: LockEntryIdentity;
  /** Whether entry paths resolve through a held directory descriptor. */
  readonly bound: boolean;
  /** Path that reads, creates or removes the directory's entries. */
  readonly root: string;
  /** Path that reads, creates or removes the named entry of this directory. */
  entryPath(name: string): string;
  /** Re-walk the tracker path; refuse with lock_directory_replaced unless it still names this directory. */
  assertStillConfined(): Promise<void>;
  /**
   * Run right before a pathname step: re-walks an unbound directory like
   * `assertStillConfined`, and does nothing for a bound one, whose entry
   * paths cannot be redirected.
   */
  assertStepConfined(): Promise<void>;
  /** Restate a native error message with the tracker path in place of the descriptor path. */
  describe(message: string): string;
  /**
   * Restate a native error that names the descriptor path (message, `path`
   * and `dest`) with the tracker path, keeping its code; other values are
   * returned unchanged.
   */
  restate(error: unknown): unknown;
  /** Release the held descriptor, if any. */
  close(): Promise<void>;
}

function buildConfinedLockDirectory(params: {
  pmRoot: string;
  lockPath: string;
  id: string;
  directoryPath: string;
  identity: LockEntryIdentity;
  handle: FileHandle | null;
}): ConfinedLockDirectory {
  let handle = params.handle;
  const root = handle === null ? params.directoryPath : `${PROC_SELF_FD}/${handle.fd}`;
  // The descriptor path (only slashes, letters and digits) is a prefix of
  // longer descriptor numbers, so it is replaced only where its number ends.
  const descriptorPath = handle === null ? null : new RegExp(`${root}(?![0-9])`, "gu");
  const describe = (message: string): string =>
    descriptorPath === null ? message : message.replace(descriptorPath, () => params.directoryPath);
  const assertStillConfined = async (): Promise<void> => {
    let current: LockEntryIdentity | null;
    try {
      current = await inspectConfinedLockDirectory(params.pmRoot, params.lockPath, params.id, false);
    } catch {
      current = null;
    }
    if (current !== null && sameIdentity(params.identity, current)) return;
    throw buildLockPathUnsafeError({
      pmRoot: params.pmRoot,
      lockPath: params.lockPath,
      id: params.id,
      reason: "lock_directory_replaced",
    });
  };
  return {
    path: params.directoryPath,
    identity: params.identity,
    bound: handle !== null,
    root,
    entryPath: (name) => path.join(root, name),
    assertStillConfined,
    assertStepConfined: async () => {
      if (descriptorPath === null) await assertStillConfined();
    },
    describe,
    restate: (error) => {
      if (descriptorPath === null || !(error instanceof Error) || error instanceof PmCliError) return error;
      const native = error as Error & { path?: unknown; dest?: unknown };
      native.message = describe(native.message);
      if (typeof native.path === "string") native.path = describe(native.path);
      if (typeof native.dest === "string") native.dest = describe(native.dest);
      return native;
    },
    close: async () => {
      const held = handle;
      handle = null;
      await held?.close();
    },
  };
}

function hasErrorCode(error: unknown, codes: readonly string[]): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    codes.includes(String((error as { code?: unknown }).code))
  );
}

/**
 * Open flags for a read-only descriptor on a directory that refuses a final
 * symlink, or null when the runtime does not define both flags.
 */
export function lockDirectoryOpenFlags(constants: {
  readonly O_RDONLY: number;
  readonly O_DIRECTORY?: number;
  readonly O_NOFOLLOW?: number;
}): number | null {
  if (constants.O_DIRECTORY === undefined || constants.O_NOFOLLOW === undefined) return null;
  return constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
}

/**
 * Open a descriptor on the lock directory without following a final symlink,
 * or null where none can be held: off Linux, without the open flags, or when
 * the host refuses the open for a reason that is not a changed directory.
 * ELOOP and ENOTDIR mean a component is a symlink or not a directory: the
 * confinement walk then names the refusal, and a walk that passes means the
 * directory changed between the open and the walk.
 */
async function openLockDirectoryDescriptor(params: {
  pmRoot: string;
  lockPath: string;
  id: string;
  directoryPath: string;
  platform: NodeJS.Platform;
}): Promise<FileHandle | null> {
  const flags = lockDirectoryOpenFlags(fsConstants);
  if (params.platform !== "linux" || flags === null) return null;
  try {
    return await fs.open(params.directoryPath, flags);
  } catch (error: unknown) {
    if (isFileMissingError(error)) throw error;
    if (!hasErrorCode(error, ["ELOOP", "ENOTDIR"])) return null;
    await inspectConfinedLockDirectory(params.pmRoot, params.lockPath, params.id, false);
    throw buildLockPathUnsafeError({
      pmRoot: params.pmRoot,
      lockPath: params.lockPath,
      id: params.id,
      reason: "lock_directory_replaced",
    });
  }
}

/** Whether `root` resolves to the directory with `identity`; false when procfs cannot show it. */
async function resolvesToIdentity(root: string, identity: LockEntryIdentity): Promise<boolean> {
  try {
    return sameIdentity(identity, await fs.stat(root, { bigint: true }));
  } catch {
    return false;
  }
}

/**
 * Verify the directory that holds `lockPath` and bind it for the entry
 * operations that follow (see {@link ConfinedLockDirectory}). The descriptor is
 * opened first and the confinement walk runs after it, so equal identities
 * prove that the held directory is the one the tracker path named through
 * real directories at the moment of the walk. A missing directory rethrows the
 * native error. On Linux, a descriptor whose procfs path does not resolve to
 * the same directory is released and the directory is used unbound.
 */
export async function bindConfinedLockDirectory(
  pmRoot: string,
  lockPath: string,
  id: string,
  platform: NodeJS.Platform = process.platform,
): Promise<ConfinedLockDirectory> {
  const directoryPath = path.dirname(path.resolve(lockPath));
  let handle = await openLockDirectoryDescriptor({ pmRoot, lockPath, id, directoryPath, platform });
  try {
    const identity = await inspectConfinedLockDirectory(pmRoot, lockPath, id, false);
    if (handle !== null) {
      if (!sameIdentity(identity, await handle.stat({ bigint: true }))) {
        throw buildLockPathUnsafeError({ pmRoot, lockPath, id, reason: "lock_directory_replaced" });
      }
      if (!(await resolvesToIdentity(`${PROC_SELF_FD}/${handle.fd}`, identity))) {
        const unusable = handle;
        handle = null;
        await unusable.close();
      }
    }
    return buildConfinedLockDirectory({ pmRoot, lockPath, id, directoryPath, identity, handle });
  } catch (error: unknown) {
    await handle?.close();
    throw error;
  }
}

/**
 * Refuse a lock entry that is itself a symlink instead of waiting on it as a
 * peer's lock. Only ENOENT means the entry is absent. On Windows, EPERM,
 * EACCES and EBUSY mean a released lock is still delete-pending, so the caller
 * keeps waiting as it would for a peer; any other failure is rethrown, since
 * a lock the caller cannot inspect must not be waited on as a peer's.
 * `entryPath` reads the entry through a bound directory when one is held.
 */
export async function assertLockEntryNotSymlink(
  pmRoot: string,
  lockPath: string,
  id: string,
  entryPath: string = lockPath,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  let stats: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stats = await fs.lstat(entryPath);
  } catch (error: unknown) {
    if (isFileMissingError(error)) return;
    if (platform === "win32" && hasErrorCode(error, ["EPERM", "EACCES", "EBUSY"])) return;
    throw error;
  }
  if (stats.isSymbolicLink()) {
    throw buildLockPathUnsafeError({
      pmRoot,
      lockPath,
      id,
      reason: "lock_entry_symlink",
      component: lockPath,
    });
  }
}

/**
 * Where the created inode can be found for the refusal (GH-1652): through the
 * held descriptor's current location (procfs names it even after a rename),
 * or else the resolved tracker path. A candidate is reported only when it
 * holds the created inode, so a peer's lock is never named as residue.
 */
async function locateCreationResidue(
  lockPath: string,
  directory: ConfinedLockDirectory,
  created: LockEntryIdentity,
): Promise<string | undefined> {
  const name = path.basename(lockPath);
  const candidates: Array<() => Promise<string>> = [
    async () => path.join(await fs.readlink(directory.root), name),
    async () => path.join(await fs.realpath(path.dirname(lockPath)), name),
  ];
  for (const candidate of directory.bound ? candidates : candidates.slice(1)) {
    try {
      const entry = await candidate();
      if (sameIdentity(created, await fs.lstat(entry, { bigint: true }))) return entry;
    } catch {
      // This candidate cannot show the residue; try the next one.
    }
  }
  return undefined;
}

/**
 * Prove that the lock just created through `handle` is the only name of its
 * inode and is the entry at `lockPath` inside the directory bound before the
 * create. The entry is read through the bound directory where one is held,
 * the tracker path must still name that directory, and the inode must have
 * exactly one link, so a hard link placed at the tracker path while the
 * create landed elsewhere cannot pass. A failed proof refuses with
 * lock_path_unsafe instead of returning a lease that excludes no one. The
 * created entry is left in place and named in the refusal (GH-1652): Node has
 * no descriptor-relative conditional unlink, and a check followed by an
 * unlink, even through a bound directory, could remove a peer's lock that
 * replaced the entry in between.
 */
export async function verifyConfinedLockCreation(params: {
  pmRoot: string;
  lockPath: string;
  id: string;
  handle: FileHandle;
  directory: ConfinedLockDirectory;
}): Promise<void> {
  const createdStats = await params.handle.stat({ bigint: true });
  const created: LockEntryIdentity = {
    dev: createdStats.dev,
    ino: createdStats.ino,
  };
  let confined: boolean;
  try {
    await params.directory.assertStillConfined();
    const entry = await fs.lstat(params.directory.entryPath(path.basename(params.lockPath)), { bigint: true });
    // The link count is read from the same snapshot as the identity. A
    // filesystem that reports no link count (0) cannot show a second name.
    confined = !entry.isSymbolicLink() && sameIdentity(created, entry) && entry.nlink <= 1n;
  } catch {
    confined = false;
  }
  if (confined) return;
  const residuePath = await locateCreationResidue(params.lockPath, params.directory, created);
  throw buildLockPathUnsafeError({
    pmRoot: params.pmRoot,
    lockPath: params.lockPath,
    id: params.id,
    reason: "lock_directory_replaced",
    residue: { ...(residuePath === undefined ? {} : { path: residuePath }), ...created },
  });
}
