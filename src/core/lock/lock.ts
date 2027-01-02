/**
 * @module core/lock/lock
 *
 * Coordinates tracker lock ownership and cleanup for Lock.
 */
import { isFileMissingError } from "../fs/fs-utils.js";
import { constants as fsConstants, type BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  runActiveOnReadHooks,
  runActiveOnWriteHooks,
  runActiveServiceOverride,
} from "../extensions/index.js";
import { runAsExtensionCallback } from "../extensions/callback-scope.js";
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError, type PmCliErrorContext } from "../shared/errors.js";
import { toErrorMessage } from "../shared/primitives.js";
import { getLockPath, getSettingsPath, pathFromCurrentDirectory, trackerScopeArgs } from "../store/paths.js";
import { renderPmCommand } from "../shared/command-line.js";
import { nowIso } from "../shared/time.js";

import {
  LOCK_PATH_UNSAFE_CODE,
  assertLockEntryNotSymlink,
  bindConfinedLockDirectory,
  lockEntryReadOptions,
  confirmConfinedLockCreation,
  inspectConfinedLockDirectory,
  refuseConfinedLockCreation,
  verifyConfinedLockCreation,
  type ConfinedLockDirectory,
} from "./lock-confinement.js";
import {
  captureProcessIdentity,
  inspectProcessOwner,
  isProcessIdentityAlive,
  readHostIdentity,
  parseLinuxProcessStartIdentity,
  readProcessStartIdentity,
  type ProcessIdentity,
  type RecordedProcessIdentity,
} from "../shared/process-identity.js";

interface LockInfo extends RecordedProcessIdentity {
  id: string;
  pid: number;
  owner: string;
  token?: string;
  created_at: string;
  ttl_seconds: number;
}

type LockWriteOp = "lock:create" | "lock:release" | "lock:stale_remove";

interface LockReadResult {
  info: LockInfo | null;
  warnings: string[];
}

interface StaleLockRemovalResult {
  lockInfo: LockReadResult;
  shouldRetryCreate: boolean;
  staleRemovalCounted: boolean;
}

interface StaleCleanupGateOwner extends Omit<ProcessIdentity, "host_identity"> {
  host_identity?: unknown;
  token: string;
}

/** The warning of a lock whose text is no JSON, such as one whose writer has not finished. */
const LOCK_INFO_INCOMPLETE = "lock_info_invalid_json";
/** The warning of a lock Windows cannot read, which it may still be removing. */
const LOCK_INFO_DELETE_PENDING = "lock_info_delete_pending";
/** The warning of a lock that cannot be read for any other reason, such as its permissions. */
const LOCK_INFO_READ_FAILED = "lock_info_read_failed";

function parseLockInfo(raw: string): LockReadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return {
      info: null,
      warnings: [LOCK_INFO_INCOMPLETE],
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      info: null,
      warnings: ["lock_info_invalid_shape"],
    };
  }
  const candidate = parsed as Record<string, unknown>;
  const id = candidate.id;
  const pid = candidate.pid;
  const owner = candidate.owner;
  const token = candidate.token;
  const createdAt = candidate.created_at;
  const ttlSeconds = candidate.ttl_seconds;
  if (
    typeof id !== "string" ||
    typeof pid !== "number" ||
    !Number.isFinite(pid) ||
    typeof owner !== "string" ||
    (token !== undefined &&
      (typeof token !== "string" || token.trim().length === 0)) ||
    typeof createdAt !== "string" ||
    typeof ttlSeconds !== "number" ||
    !Number.isFinite(ttlSeconds)
  ) {
    return {
      info: null,
      warnings: ["lock_info_invalid_shape"],
    };
  }
  return {
    info: {
      id,
      pid,
      owner,
      ...(typeof token === "string" ? { token } : {}),
      created_at: createdAt,
      ttl_seconds: ttlSeconds,
      host_identity: candidate.host_identity,
      process_start_identity: candidate.process_start_identity,
    },
    warnings: [],
  };
}

/**
 * Read and parse a lock. `entryPath` reads it through a bound lock directory
 * when one is held; hooks always see the tracker path `lockPath`.
 */
async function readLockInfo(
  lockPath: string,
  emitReadHook = true,
  entryPath: string = lockPath,
): Promise<LockReadResult> {
  try {
    const raw = await fs.readFile(entryPath, lockEntryReadOptions());
    if (emitReadHook) {
      await runActiveOnReadHooks({
        path: lockPath,
        scope: "project",
      });
    }
    return parseLockInfo(raw);
  } catch (error: unknown) {
    if (isFileMissingError(error)) {
      return {
        info: null,
        warnings: [],
      };
    }
    // Windows denies the read of a lock whose removal has not finished, and no error code tells that from other failures.
    return {
      info: null,
      warnings: [process.platform === "win32" ? LOCK_INFO_DELETE_PENDING : LOCK_INFO_READ_FAILED],
    };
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

/**
 * Classify exclusive-create failures that prove another lock lifecycle is in
 * flight. Windows can report `EPERM`, `EACCES`, or `EBUSY` while a just-unlinked
 * lock is still delete-pending; treating those as fatal makes bounded lock
 * waiting fail nondeterministically. Existing paths are contention on every
 * host. A missing or temporarily unstatable Windows path is contention only
 * when its parent remains writable, preserving genuine permission failures.
 */
async function isLockCreateContention(
  error: unknown,
  lockPath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (isErrno(error, "EEXIST")) return true;
  if (
    !isErrno(error, "EPERM") &&
    !isErrno(error, "EACCES") &&
    !isErrno(error, "EBUSY")
  ) {
    return false;
  }
  try {
    await fs.lstat(lockPath);
    return true;
  } catch (probeError: unknown) {
    if (
      platform !== "win32" ||
      (!isFileMissingError(probeError) &&
        !isErrno(probeError, "EPERM") &&
        !isErrno(probeError, "EACCES") &&
        !isErrno(probeError, "EBUSY"))
    ) {
      return false;
    }
  }
  try {
    await fs.access(path.dirname(lockPath), fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

const LOCK_STORAGE_PERMISSION_REMEDY = "Make the locks folder of the tracker writable for the user that runs pm, then retry the same operation.";
const LOCK_STORAGE_SPACE_REMEDY = "Free space on the storage that holds the tracker, then retry the same operation.";
/** What makes the lock folder usable again, by the code of the file error that stopped it. */
const LOCK_STORAGE_REMEDIES: ReadonlyMap<string, string> = new Map([
  ["EACCES", LOCK_STORAGE_PERMISSION_REMEDY],
  ["EPERM", LOCK_STORAGE_PERMISSION_REMEDY],
  ["ERR_ACCESS_DENIED", "Let the Node process write to the tracker (its permission model needs --allow-fs-write for that folder), then retry the same operation."],
  ["EROFS", "Mount the storage that holds the tracker writable, or use a writable copy, then retry the same operation."],
  ["ENOSPC", LOCK_STORAGE_SPACE_REMEDY],
  ["EDQUOT", LOCK_STORAGE_SPACE_REMEDY],
]);

/** The code of a native file error (`EACCES`), or of a step Node's permission model denied, or undefined for any other value. */
function fileErrorCode(error: unknown): string | undefined {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  return typeof code === "string" && /^(?:E[A-Z0-9]+|ERR_ACCESS_DENIED)$/u.test(code) ? code : undefined;
}

/**
 * Refuse with the file error that stopped a lock step, kept as the cause. Waiting or retrying never helps then, so
 * this is no `lock_conflict` (GH-1900). An error that is no file error keeps only its message.
 */
function buildLockStorageError(id: string, lockPath: string, summary: string, cause: unknown): PmCliError {
  const errorCode = fileErrorCode(cause);
  const refusal = errorCode === undefined ? new PmCliError(summary, EXIT_CODE.GENERIC_FAILURE) : new PmCliError(summary, EXIT_CODE.GENERIC_FAILURE, {
    code: "lock_storage_failed",
    item_id: id,
    details: { lock_path: `locks/${path.basename(lockPath)}`, error_code: errorCode },
    why: "pm writes a lock into the tracker before it changes anything, and the storage refused that file.",
    required: LOCK_STORAGE_REMEDIES.get(errorCode) ?? "Check the storage that holds the locks folder of the tracker, then retry the same operation.",
  });
  refusal.cause = cause;
  return refusal;
}

/** Whether a lock was refused because a peer holds it or its storage failed, so an optional cache does without it. */
export function isLockUnavailable(error: unknown): boolean {
  return error instanceof PmCliError && (error.code === "lock_conflict" || error.code === "lock_storage_failed");
}

/**
 * Whether a failed step of the cleanup gate shows a peer at work: the entry exists, or a peer took it away. Windows
 * also denies access to an entry that is still being deleted. Every other error is one of the storage.
 */
async function isGateContention(error: unknown, gatePath: string, platform?: NodeJS.Platform): Promise<boolean> {
  if (isFileMissingError(error) || isErrno(error, "EEXIST") || isErrno(error, "ENOTEMPTY")) return true;
  return (platform ?? process.platform) === "win32" && isLockCreateContention(error, gatePath, platform);
}

/** Answer null for contention, so the caller waits, and throw any other error of a gate step (GH-1900). */
async function contendedGate(error: unknown, gatePath: string): Promise<null> {
  if (await isGateContention(error, gatePath)) return null;
  throw error;
}

async function emitLockWriteHook(
  lockPath: string,
  op: LockWriteOp,
): Promise<void> {
  await runActiveOnWriteHooks({
    path: lockPath,
    scope: "project",
    op,
  });
}

async function buildLockPayload(
  id: string,
  owner: string,
  ttlSeconds: number,
  token: string = randomUUID(),
): Promise<LockInfo> {
  return {
    ...(await captureProcessIdentity()),
    id,
    owner,
    token,
    created_at: nowIso(),
    ttl_seconds: ttlSeconds,
  };
}

/**
 * Verify the lock directory and bind it for one acquisition attempt. A
 * symlinked lock directory refuses before mkdir or the cleanup gate can follow
 * it out of the tracker (pm-gh1647). Without `createParentDirectories`, a
 * missing directory keeps its native error.
 */
async function openAcquisitionDirectory(
  pmRoot: string,
  lockPath: string,
  id: string,
  createParentDirectories: boolean,
): Promise<ConfinedLockDirectory> {
  const existingDirectory = await inspectConfinedLockDirectory(
    pmRoot,
    lockPath,
    id,
  );
  if (existingDirectory === null) {
    if (createParentDirectories)
      await fs.mkdir(path.dirname(lockPath), { recursive: true });
    else await fs.access(path.dirname(lockPath));
  }
  return bindConfinedLockDirectory(pmRoot, lockPath, id);
}

/**
 * Publish owner metadata while holding the stale-cleanup coordination gate so
 * an empty, exclusively created file cannot be reclaimed by a competing owner.
 * The gate and the lock are created through the bound directory. Failed
 * initialization closes and removes only the file this call created.
 */
type CreatedLockIdentity = Awaited<ReturnType<typeof verifyConfinedLockCreation>>;

function isLockPathUnsafeError(error: unknown): boolean {
  return error instanceof PmCliError && error.code === LOCK_PATH_UNSAFE_CODE;
}

async function createLockFile(
  directory: ConfinedLockDirectory,
  pmRoot: string,
  lockPath: string,
  id: string,
  owner: string,
  ttlSeconds: number,
  token: string,
): Promise<string> {
  const entryPath = directory.entryPath(path.basename(lockPath));
  // Publication of an empty file precedes its owner JSON. Fence both steps
  // against stale cleanup so no peer can reclaim a live initializing owner.
  const releaseCleanupGate = await acquireStaleCleanupGate(entryPath, id, directory.assertStepConfined);
  if (releaseCleanupGate === null) {
    // A removed parent is absence, not another owner's initializing lock.
    // Preserve its native error instead of spending the contention budget.
    await fs.access(path.dirname(lockPath));
    throw Object.assign(new Error("Lock initialization is contended"), {
      code: "EEXIST",
    });
  }
  const creation = { pmRoot, lockPath, id, directory };
  let published: { createdAt: string; created: CreatedLockIdentity } | undefined;
  let failure: unknown;
  try {
    published = await publishLockFile(creation, entryPath, owner, ttlSeconds, token);
  } catch (error: unknown) {
    failure = error;
  }
  try {
    await releaseCleanupGate();
  } catch (releaseError: unknown) {
    // A creation that already refused keeps its own refusal, which names its
    // residue. Otherwise a replacement seen while releasing the gate refuses
    // the lease too.
    if (isLockPathUnsafeError(failure)) throw failure;
    if (published !== undefined && isLockPathUnsafeError(releaseError)) {
      throw await refuseConfinedLockCreation({ ...creation, created: published.created });
    }
    throw releaseError;
  }
  if (published === undefined) throw failure;
  await emitLockWriteHook(lockPath, "lock:create");
  // The hook may await extension code: confirm again before the lease.
  await confirmConfinedLockCreation({ ...creation, created: published.created });
  return published.createdAt;
}

/** Create, prove, write and confirm the lock entry while the cleanup gate is held. */
async function publishLockFile(
  creation: { pmRoot: string; lockPath: string; id: string; directory: ConfinedLockDirectory },
  entryPath: string,
  owner: string,
  ttlSeconds: number,
  token: string,
): Promise<{ createdAt: string; created: CreatedLockIdentity }> {
  const { directory, lockPath, id } = creation;
  await directory.assertStepConfined();
  const handle = await fs.open(entryPath, "wx");
  let created: CreatedLockIdentity;
  try {
    created = await verifyConfinedLockCreation({ ...creation, handle });
  } catch (error) {
    // The created lock is not the confined entry; lockPath may name a
    // peer's lock, so it is never unlinked on this path.
    await handle.close();
    throw error;
  }
  let createdAt: string;
  try {
    try {
      const payload = await buildLockPayload(id, owner, ttlSeconds, token);
      createdAt = payload.created_at;
      await handle.writeFile(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    // A directory replaced while the payload was written leaves its entry
    // in place, named as residue: the tracker path may now name a peer's lock.
    // The tracker path is walked even when the directory is bound, so a
    // moved directory is reported rather than cleaned up through the binding.
    try {
      await directory.assertStillConfined();
    } catch {
      throw await refuseConfinedLockCreation({ ...creation, created });
    }
    await unlinkLockWithHook(entryPath, "lock:release", lockPath);
    throw error;
  }
  // Never return a lease for a lock in a directory that was moved away.
  await confirmConfinedLockCreation({ ...creation, created });
  return { createdAt, created };
}

async function unlinkLockWithHook(
  entryPath: string,
  op: "lock:release" | "lock:stale_remove",
  hookPath: string = entryPath,
): Promise<boolean> {
  try {
    await fs.unlink(entryPath);
    await emitLockWriteHook(hookPath, op);
    return true;
  } catch {
    // Lock cleanup is best-effort.
    return false;
  }
}

async function releaseOwnedLock(
  lockPath: string,
  id: string,
  owner: string,
  token: string,
): Promise<void> {
  const startedAtMs = performance.now();
  let backoffMs = LOCK_WAIT_INITIAL_DELAY_MS;
  for (;;) {
    // The work under the lock is done, so a storage error here only leaves the lock to its expiry.
    const releaseCleanupGate = await acquireStaleCleanupGate(lockPath, id).catch(() => null);
    if (releaseCleanupGate !== null) {
      try {
        const current = await readLockInfo(lockPath, false);
        if (isOwnedLock(current.info, id, owner, token)) {
          await unlinkLockWithHook(lockPath, "lock:release");
        }
      } finally {
        await releaseCleanupGate();
      }
      return;
    }
    const current = await readLockInfo(lockPath, false);
    if (!isOwnedLock(current.info, id, owner, token)) {
      return;
    }
    const elapsedMs = performance.now() - startedAtMs;
    if (elapsedMs >= LOCK_RELEASE_GATE_WAIT_MS) {
      return;
    }
    await sleepWithJitter(
      Math.min(backoffMs, LOCK_RELEASE_GATE_WAIT_MS - elapsedMs),
    );
    backoffMs = Math.min(backoffMs * 2, LOCK_WAIT_MAX_DELAY_MS);
  }
}

function isOwnedLock(
  info: LockInfo | null,
  id: string,
  owner: string,
  token: string,
): boolean {
  return (
    info?.id === id &&
    info.pid === process.pid &&
    info.owner === owner &&
    info.token === token
  );
}

function isStaleLock(info: LockInfo | null, ttlSeconds: number): boolean {
  const createdAtMs = info?.created_at
    ? Date.parse(info.created_at)
    : Number.NaN;
  const ageMs = Number.isFinite(createdAtMs)
    ? Date.now() - createdAtMs
    : Number.POSITIVE_INFINITY;
  return ageMs > ttlSeconds * 1000;
}

async function isConfirmedDeadLock(info: LockInfo | null): Promise<boolean> {
  return (
    info !== null &&
    Number.isFinite(Date.parse(info.created_at)) &&
    (await inspectProcessOwner(info)) === "dead"
  );
}

/**
 * Whether a contender may replace this lease: once its own TTL has passed, or
 * the owner is proven dead. One that respects the owner also waits for the TTL
 * the owner recorded, and, unless it respects no more than that lease, for as
 * long as the owner is known to be alive.
 */
async function isReclaimableLock(
  info: LockInfo | null,
  { ttlSeconds, respectOwner }: { ttlSeconds: number; respectOwner?: AcquireLockOptions["respectOwner"] },
): Promise<boolean> {
  if (!respectOwner || info === null) return isStaleLock(info, ttlSeconds) || (await isConfirmedDeadLock(info));
  if (respectOwner !== "lease" && (await inspectProcessOwner(info)) === "alive") return false;
  return isStaleLock(info, Math.max(ttlSeconds, info.ttl_seconds)) || (await isConfirmedDeadLock(info));
}

/** What decides whether a contender may replace a lock: its own lease, the owner it respects, and whether it forces. */
type ReplacementPolicy = Parameters<typeof isReclaimableLock>[1] & { force: boolean };

/** Whether the read of a lock failed, which says nothing about its content. */
function isUnreadLock([defect]: readonly string[]): boolean {
  return defect === LOCK_INFO_READ_FAILED || defect === LOCK_INFO_DELETE_PENDING;
}

/**
 * Whether a lock whose owner is unknown still counts as held. Text that is no
 * JSON is being written, which takes a moment. A file that cannot be read can
 * belong to a running writer of another user, or be one Windows is still
 * removing, and nothing says how long its lease lasts, so only force goes by
 * its age. What is older has the stale policy decide, so a lock a crash left
 * behind is still recovered. A date ahead of this clock proves nothing over
 * (pm-w35ygc, pm-rv1syq).
 */
async function isOwnerlessLockHeld({ warnings: [defect = ""] }: LockReadResult, entryPath: string, { ttlSeconds, force }: ReplacementPolicy): Promise<boolean> {
  const isUnread = isUnreadLock([defect]);
  if (isUnread && !force) return true;
  const heldMs = defect === LOCK_INFO_INCOMPLETE ? INCOMPLETE_LOCK_GRACE_MS : isUnread ? ttlSeconds * 1000 : 0;
  if (heldMs === 0) return false;
  try {
    return Date.now() - (await fs.lstat(entryPath)).mtimeMs < heldMs;
  } catch (error: unknown) {
    // One that is gone was released, and any other failure says nothing.
    return !isFileMissingError(error);
  }
}

/** Whether a contender may replace the lock it has just read: no unknown owner holds it, and its lease is over. */
async function isReplaceableLock(read: LockReadResult, entryPath: string, policy: ReplacementPolicy): Promise<boolean> {
  return !(await isOwnerlessLockHeld(read, entryPath, policy)) && (await isReclaimableLock(read.info, policy));
}

/** Observe a built-in lock's owner lease without acquiring it or changing storage. */
export async function hasUnexpiredLockOwner(
  pmRoot: string,
  id: string,
  ownerPrefix: string,
): Promise<boolean> {
  const { info } = await readLockInfo(getLockPath(pmRoot, id), false);
  return (
    info !== null &&
    info.owner.startsWith(ownerPrefix) &&
    !(await isReclaimableLock(info, { ttlSeconds: info.ttl_seconds }))
  );
}

/**
 * Whether a writer can be at work under a lock, seen without acquiring it or changing storage. A lock nobody can read,
 * or whose owner has not finished writing it, counts as held, as it does for who wants to take it.
 */
export async function isLockHeld(pmRoot: string, id: string): Promise<boolean> {
  const entryPath = getLockPath(pmRoot, id);
  const read = await readLockInfo(entryPath, false);
  if (read.info === null) return isOwnerlessLockHeld(read, entryPath, { ttlSeconds: 0, force: false });
  return !(await isReclaimableLock(read.info, { ttlSeconds: read.info.ttl_seconds })) || (await isCommitRunning(`${entryPath}${STALE_CLEANUP_GATE_SUFFIX}`));
}

/** Whether a commit can still be running under a lock whose lease is over. It holds the cleanup gate until it has ended. */
async function isCommitRunning(gatePath: string): Promise<boolean> {
  const before = await observeGate(gatePath);
  // A commit that has just ended took its gate along.
  if (before === undefined) return false;
  if (await isGateInUse(gatePath, Date.now() - before.madeAt)) return true;
  // What was judged must still be the gate that is there: another one belongs to another commit.
  const after = await observeGate(gatePath);
  return after !== undefined && after.generation !== before.generation;
}

/** Name the gate that is there and when it was made. One nobody can look at counts as just made, and undefined stands for none. */
async function observeGate(gatePath: string): Promise<{ generation: string; madeAt: number } | undefined> {
  return fs.lstat(gatePath).then(
    ({ ino, mtimeMs }) => ({ generation: `${ino}:${mtimeMs}`, madeAt: mtimeMs }),
    (error: unknown) => (isFileMissingError(error) ? undefined : { generation: "unknown", madeAt: Date.now() }),
  );
}

/** Whether the owner of a gate can still be at work, by the rules under which a contender retires one that was left behind. */
async function isGateInUse(gatePath: string, ageMs: number): Promise<boolean> {
  const owner = await readStaleCleanupGateOwner(gatePath);
  if (owner === undefined) return true;
  if (owner !== null && (await inspectProcessOwner(owner)) === "dead") return false;
  if (owner !== null && !(await canProbeGateOwner(owner))) return true;
  return ageMs <= STALE_CLEANUP_GATE_STALE_MS || (owner !== null && (await isProcessIdentityAlive(owner, ageMs, Number.POSITIVE_INFINITY)));
}

function lockOwnerSuffix(info: LockInfo | null): string {
  return info?.owner ? ` (owner ${info.owner})` : "";
}

const LOCK_WAIT_INITIAL_DELAY_MS = 25;
const LOCK_WAIT_MAX_DELAY_MS = 200;
const LOCK_CONFLICT_RETRY_HINT_MS = 250;
/** Hard ceiling for a wait whose no-progress window keeps restarting on owner handoffs. */
const LOCK_PROGRESS_MAX_WAIT_MS = 120_000;
const MAX_STALE_LOCK_REMOVALS = 3;
const STALE_CLEANUP_GATE_SUFFIX = ".stale-cleanup";

/**
 * Runs right before each pathname step on a cleanup gate or recovery audit,
 * refusing with lock_path_unsafe when an unbound lock directory was replaced
 * (pm-jd2zim). Absent where the paths cannot be redirected: a bound
 * directory, or a lease release and commit fence, which act by tracker path.
 */
type LockStepGuard = (() => Promise<void>) | undefined;
const STALE_CLEANUP_GATE_OWNER_FILE = "owner.json";
const STALE_CLEANUP_GATE_STALE_MS = 10_000;
/** How long a lock without its whole content is taken for one that is being written: as long as a cleanup gate without an owner. */
const INCOMPLETE_LOCK_GRACE_MS = STALE_CLEANUP_GATE_STALE_MS;
const LOCK_RELEASE_GATE_WAIT_MS =
  STALE_CLEANUP_GATE_STALE_MS + LOCK_WAIT_MAX_DELAY_MS;

function parseNonNegativeIntegerWaitMs(
  value: string | number | undefined,
): number | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  return undefined;
}

/** Resolves the effective bounded wait budget for a contended lock: the PM_LOCK_WAIT_MS environment override wins when it parses as a non-negative integer, then the caller-provided budget (settings `locks.wait_ms`), then 0 (fail-fast, the pre-wait behavior). */
export function resolveLockWaitMs(waitMs: number | undefined): number {
  const envRaw = process.env.PM_LOCK_WAIT_MS;
  const envParsed = parseNonNegativeIntegerWaitMs(envRaw);
  if (envParsed !== undefined) {
    return envParsed;
  }
  const callerParsed = parseNonNegativeIntegerWaitMs(waitMs);
  if (callerParsed !== undefined) {
    return callerParsed;
  }
  return 0;
}

/** Apply a caller's retry ceiling after resolving the ordinary environment policy. */
function cappedLockWaitMs(
  waitMs: number | undefined,
  maxWaitMs: number | undefined,
): number {
  return Math.min(resolveLockWaitMs(waitMs), maxWaitMs ?? Infinity);
}

function sleepWithJitter(baseDelayMs: number): Promise<void> {
  const jitteredMs = Math.max(
    1,
    Math.round(baseDelayMs * (0.5 + Math.random())),
  );
  return new Promise((resolve) => setTimeout(resolve, jitteredMs));
}

/** The pm gc command for the locks below this folder, scoped to it (GH-1706). Undefined where the folder is no tracker, such as a Git directory, because pm gc cannot run there. */
async function lockCleanupCommand(lockRoot: string, ...flags: string[]): Promise<string | undefined> {
  try {
    await fs.access(getSettingsPath(lockRoot));
  } catch {
    return undefined;
  }
  return renderPmCommand([...trackerScopeArgs(lockRoot), "gc", "--scope", "locks", ...flags]);
}

async function buildLockConflictError(
  lockPath: string,
  id: string,
  { info, warnings: [ownerless] }: LockReadResult,
  waitedMs: number,
  ownerHandoffs = 0,
): Promise<PmCliError> {
  waitedMs = Math.floor(waitedMs);
  const inspect = await lockCleanupCommand(path.dirname(path.dirname(lockPath)), "--dry-run");
  const ownerState = await inspectProcessOwner(info);
  const handoffSuffix =
    ownerHandoffs > 0 ? ` across ${ownerHandoffs} owner handoff(s)` : "";
  const waitedSuffix =
    waitedMs > 0 ? ` after waiting ${waitedMs}ms${handoffSuffix}` : "";
  return new PmCliError(
    `Item ${id} is locked${lockOwnerSuffix(info)} (${ownerless === undefined ? `owner process ${ownerState}` : `owner unknown: ${ownerless}`})${waitedSuffix}`,
    EXIT_CODE.CONFLICT,
    {
      code: "lock_conflict",
      item_id: id,
      reason: ownerless ?? `lock_owner_${ownerState}`,
      required: `Wait for the owner to release the lock, then retry the same operation. Set PM_LOCK_WAIT_MS to a larger bounded millisecond budget when contention is expected.${inspect === undefined ? "" : ` Inspect stale receipts with ${inspect}.`}${ownerless === undefined ? "" : ` When no pm command is running any more, remove ${pathFromCurrentDirectory(lockPath)}.`}`,
      recovery: {
        retry_after_ms: LOCK_CONFLICT_RETRY_HINT_MS,
        ...(waitedMs > 0
          ? { waited_ms: waitedMs, owner_handoffs: ownerHandoffs }
          : {}),
      },
    },
  );
}

/** Outcome of observing a contended lock once while waiting for it. */
interface LockWaitObservation {
  /** The wait must stop and refuse with lock_conflict. */
  exhausted: boolean;
  /** Milliseconds since the wait started. */
  elapsedMs: number;
  /** Longest sleep that stays inside both the stall window and the ceiling. */
  remainingMs: number;
  /** Lock generations observed to change hands so far. */
  ownerHandoffs: number;
}

/**
 * Track a no-progress wait window: every observed owner handoff restarts it,
 * while the total wait stays bounded by `totalCeilingMs`.
 */
function createLockWaitTracker(waitBudgetMs: number, totalCeilingMs: number) {
  const startedAtMs = performance.now();
  let stallStartedAtMs = startedAtMs;
  let observedGeneration: string | undefined;
  let ownerHandoffs = 0;
  return {
    startedAtMs,
    observe({ info, warnings }: LockReadResult): LockWaitObservation {
      const nowMs = performance.now();
      // A lock that cannot be read does not say that its owner has changed. One without its content is new: no owner empties its own.
      const generation = info === null && isUnreadLock(warnings) ? observedGeneration : lockGenerationKey(info);
      if (
        observedGeneration !== undefined &&
        generation !== observedGeneration
      ) {
        ownerHandoffs += 1;
        stallStartedAtMs = nowMs;
      }
      observedGeneration = generation;
      const elapsedMs = nowMs - startedAtMs;
      const stalledMs = nowMs - stallStartedAtMs;
      return {
        exhausted:
          waitBudgetMs === 0 ||
          stalledMs >= waitBudgetMs ||
          elapsedMs >= totalCeilingMs,
        elapsedMs,
        remainingMs: Math.min(
          waitBudgetMs - stalledMs,
          totalCeilingMs - elapsedMs,
        ),
        ownerHandoffs,
      };
    },
  };
}

/** Total wait ceiling: progress waits extend to LOCK_PROGRESS_MAX_WAIT_MS unless capped. */
function resolveLockWaitCeilingMs(
  waitBudgetMs: number,
  maxWaitMs: number | undefined,
  waitPolicy: AcquireLockOptions["waitPolicy"],
): number {
  if (waitPolicy !== "progress" || maxWaitMs !== undefined) return waitBudgetMs;
  return Math.max(waitBudgetMs, LOCK_PROGRESS_MAX_WAIT_MS);
}

/** Identity of one lock generation; a change proves another writer made progress. */
function lockGenerationKey(info: LockInfo | null): string {
  if (info === null) return "released";
  return info.token ?? `${info.pid}:${info.owner}:${info.created_at}`;
}

function describeLease(lease: {
  owner: string;
  acquiredAt: string;
  ttlSeconds: number;
}): NonNullable<PmCliErrorContext["lease"]> {
  // acquiredAt is the lock payload's own nowIso() stamp, so it always parses.
  const expiresAtMs = Date.parse(lease.acquiredAt) + lease.ttlSeconds * 1000;
  return {
    owner: lease.owner,
    acquired_at: lease.acquiredAt,
    ttl_seconds: lease.ttlSeconds,
    expires_at: new Date(expiresAtMs).toISOString(),
  };
}

/** Message and recovery advice for each lock_lost reason. */
function describeLockLoss(
  id: string,
  lease: { acquiredAt: string; ttlSeconds: number },
  current: LockInfo | null,
  reason: "lease_taken_over" | "lease_released" | "fence_gate_unavailable",
): { summary: string; required: string } {
  const leaseLabel = `the lease acquired at ${lease.acquiredAt} (ttl ${lease.ttlSeconds}s)`;
  if (reason === "fence_gate_unavailable") {
    // Ownership was never checked: the lease may still hold the lock.
    return {
      summary: `Lock for ${id} could not be verified before commit: ${leaseLabel} could not enter its commit fence because the stale-cleanup gate stayed held.`,
      required:
        "Retry the same operation; this writer's change was not committed. Inspect pm gc --scope locks --dry-run if the stale-cleanup gate stays held.",
    };
  }
  const holder =
    current === null
      ? "the lock no longer exists"
      : `it is now held by ${current.owner} since ${current.created_at}`;
  return {
    summary: `Lock for ${id} was lost before commit: ${leaseLabel} is no longer owned by this writer, and ${holder}.`,
    required:
      "Re-read the item and apply the mutation again; this writer's change was not committed and the newer value was kept. Keep mutation work shorter than locks.ttl_seconds, or raise locks.ttl_seconds for long-running callbacks.",
  };
}

function buildLockLostError(
  id: string,
  lease: { owner: string; acquiredAt: string; ttlSeconds: number },
  current: LockInfo | null,
  reason: "lease_taken_over" | "lease_released" | "fence_gate_unavailable",
): PmCliError {
  const { summary, required } = describeLockLoss(id, lease, current, reason);
  return new PmCliError(`${summary} Nothing was written.`, EXIT_CODE.CONFLICT, {
    code: "lock_lost",
    item_id: id,
    reason,
    lease: describeLease(lease),
    current_owner:
      current === null
        ? null
        : {
            owner: current.owner,
            pid: current.pid,
            created_at: current.created_at,
            ttl_seconds: current.ttl_seconds,
          },
    required,
    recovery: {
      retry_after_ms: LOCK_CONFLICT_RETRY_HINT_MS,
    },
  });
}

/** Wait (bounded) for the per-lock cleanup gate that every takeover must also hold; null when it stays held. */
export async function waitForStaleCleanupGate(
  lockPath: string,
  id: string,
): Promise<(() => Promise<void>) | null> {
  const startedAtMs = performance.now();
  let backoffMs = LOCK_WAIT_INITIAL_DELAY_MS;
  for (;;) {
    const releaseCleanupGate = await acquireStaleCleanupGate(lockPath, id);
    if (releaseCleanupGate !== null) return releaseCleanupGate;
    const elapsedMs = performance.now() - startedAtMs;
    if (elapsedMs >= LOCK_RELEASE_GATE_WAIT_MS) return null;
    await sleepWithJitter(
      Math.min(backoffMs, LOCK_RELEASE_GATE_WAIT_MS - elapsedMs),
    );
    backoffMs = Math.min(backoffMs * 2, LOCK_WAIT_MAX_DELAY_MS);
  }
}

/**
 * Run a commit only while this writer still owns its lock generation. Stale
 * removal and lock publication both hold the same cleanup gate, so verifying the
 * token under that gate excludes a takeover for the whole commit.
 */
async function fenceOwnedLock<T>(
  lockPath: string,
  id: string,
  lease: {
    owner: string;
    token: string;
    acquiredAt: string;
    ttlSeconds: number;
  },
  commit: () => Promise<T>,
): Promise<T> {
  const releaseCleanupGate = await waitForStaleCleanupGate(lockPath, id).catch((error: unknown) => {
    throw buildLockStorageError(id, lockPath, `Lock for ${id} could not be verified before commit: ${toErrorMessage(error)}. Nothing was written.`, error);
  });
  if (releaseCleanupGate === null) {
    const current = await readLockInfo(lockPath, false);
    throw buildLockLostError(id, lease, current.info, "fence_gate_unavailable");
  }
  try {
    const current = await readLockInfo(lockPath, false);
    if (!isOwnedLock(current.info, id, lease.owner, lease.token)) {
      throw buildLockLostError(
        id,
        lease,
        current.info,
        current.info === null ? "lease_released" : "lease_taken_over",
      );
    }
    return await commit();
  } finally {
    await releaseCleanupGate();
  }
}

type LockReleaseOverride = () => Promise<void> | void;

function resolveLockOverrideRelease(
  result: unknown,
): LockReleaseOverride | null {
  if (typeof result === "function") {
    return result as LockReleaseOverride;
  }
  if (typeof result === "object" && result !== null && "release" in result) {
    const release = (result as { release?: unknown }).release;
    return typeof release === "function"
      ? (release as LockReleaseOverride)
      : null;
  }
  return null;
}

/**
 * The cleanup step for a stale lock: pm gc --scope locks against the tracker
 * that holds it, scoped with --pm-path (relative to the working directory)
 * when that is not the tracker this directory resolves to (GH-1706). gc keeps
 * a lock it cannot read or date or whose own TTL has not run out, and cannot
 * run where the lock root is not a tracker, so those get an owner-verified
 * manual removal.
 */
async function staleLockCleanupStep(
  lockPath: string,
  relativeLockPath: string,
  gcRemovable: boolean,
): Promise<string> {
  const lockRoot = path.dirname(path.dirname(lockPath));
  const manual = `Remove ${relativeLockPath} under ${pathFromCurrentDirectory(lockRoot)} once its owner is confirmed gone, then retry the same command.`;
  if (!gcRemovable) {
    return `${manual} pm gc --scope locks keeps this lock: its metadata cannot be read or dated, or its own TTL has not run out.`;
  }
  const cleanup = await lockCleanupCommand(lockRoot);
  return cleanup === undefined ? manual : `Run ${cleanup} (add --dry-run to preview), then retry the same command.`;
}

/**
 * Whether pm gc --scope locks would remove this lock: its metadata parsed, it
 * carries a valid timestamp, and it is past its OWN recorded TTL. The caller's
 * TTL can be shorter (a lowered locks.ttl_seconds), and gc keeps a lease its
 * owner still holds by its own terms. A confirmed-dead owner never reaches the
 * refusal, because acquisition reclaims it.
 */
function isGcRemovableLock(lockInfo: LockReadResult): boolean {
  return (
    lockInfo.info !== null &&
    lockInfo.warnings.length === 0 &&
    Number.isFinite(Date.parse(lockInfo.info.created_at)) &&
    isStaleLock(lockInfo.info, lockInfo.info.ttl_seconds)
  );
}

/**
 * Refuse to reclaim an expired lease when policy requires an explicit override.
 * The refusal names the lock by its root-relative path and a cleanup that works
 * for every command; --force reclaims the lease only where a command forwards it
 * to this lock (GH-1706).
 */
async function throwIfStaleLockNeedsForce(
  id: string,
  lockPath: string,
  lockInfo: LockReadResult,
  force: boolean,
  forceRequired: boolean,
): Promise<void> {
  if (!force && forceRequired) {
    const warningSuffix =
      lockInfo.warnings.length > 0 ? ` (${lockInfo.warnings.join(",")})` : "";
    const relativeLockPath = `locks/${path.basename(lockPath)}`;
    throw new PmCliError(
      `Lock ${id} is stale${warningSuffix}; remove the expired lease, or rerun with --force where this command accepts it`,
      EXIT_CODE.CONFLICT,
      {
        code: "stale_lock_requires_override",
        details: { lock_id: id, lock_path: relativeLockPath },
        why: `The lease in ${relativeLockPath} is past its TTL, and force_required_for_stale_lock keeps an expired lease until it is removed explicitly.`,
        required: "Remove the expired lease, then retry the same command.",
        nextSteps: [await staleLockCleanupStep(lockPath, relativeLockPath, isGcRemovableLock(lockInfo))],
      },
    );
  }
}

function parseStaleCleanupGateOwner(raw: string): StaleCleanupGateOwner | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const candidate = parsed as Record<string, unknown>;
  const pid = candidate.pid;
  const token = candidate.token;
  const processStartIdentity = candidate.process_start_identity;
  if (
    typeof pid !== "number" ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof token !== "string" ||
    token.length === 0 ||
    (processStartIdentity !== undefined &&
      (typeof processStartIdentity !== "string" ||
        !/^\d+$/u.test(processStartIdentity)))
  ) {
    return null;
  }
  return {
    pid,
    token,
    host_identity: candidate.host_identity,
    ...(typeof processStartIdentity === "string"
      ? { process_start_identity: processStartIdentity }
      : {}),
  };
}

async function readStaleCleanupGateOwner(
  gatePath: string,
  guard?: LockStepGuard,
): Promise<StaleCleanupGateOwner | null | undefined> {
  // Nothing below the lock directory is followed through a symlink: a gate
  // that is not a real directory has an unknown owner, and the owner file
  // itself is opened without following a final symlink. The step guard runs
  // right before the read, and its refusal propagates (pm-jd2zim).
  await guard?.();
  let gate: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    gate = await fs.lstat(gatePath);
  } catch (error: unknown) {
    return gateOwnerReadFailure(error);
  }
  if (!gate.isDirectory()) return undefined;
  await guard?.();
  try {
    return parseStaleCleanupGateOwner(
      await fs.readFile(path.join(gatePath, STALE_CLEANUP_GATE_OWNER_FILE), lockEntryReadOptions()),
    );
  } catch (error: unknown) {
    return gateOwnerReadFailure(error);
  }
}

/**
 * Missing metadata may be abandoned initialization (null). An unreadable
 * owner is unknown (undefined), so recovery must not vacate a potentially
 * live gate.
 */
function gateOwnerReadFailure(error: unknown): null | undefined {
  return isFileMissingError(error) ? null : undefined;
}

async function removeStaleCleanupGateDirectory(
  gatePath: string,
  guard?: LockStepGuard,
  expected?: BigIntStats,
): Promise<boolean> {
  try {
    return await removeTreeSequentially(gatePath, guard, expected);
  } catch (error: unknown) {
    if (!(error instanceof GateSubtreeReplaced)) throw error;
  }
  // The removal stopped. If the gate itself is gone (a peer removed it), it
  // still counts as removed, as main's recursive removal reported.
  await guard?.();
  try {
    await fs.lstat(gatePath);
    return false;
  } catch (error: unknown) {
    return isFileMissingError(error);
  }
}

/** A directory being removed was replaced; the removal stops. */
class GateSubtreeReplaced extends Error {}

/** A directory a removal is inside, with the identity first seen there. */
interface GateAncestor {
  readonly path: string | Buffer;
  readonly stats: BigIntStats;
}

/**
 * Prove that each directory in `within` is still the directory first seen,
 * walking before each lookup, then walk once more for the step that follows.
 * Each ancestor is looked up once per step, so a deep tree costs a quadratic,
 * not exponential, number of lookups.
 */
async function proveWithin(within: readonly GateAncestor[], walk: LockStepGuard): Promise<void> {
  for (const ancestor of within) {
    if (!(await isRealSubdirectory(ancestor.path, walk, ancestor.stats))) throw new GateSubtreeReplaced();
  }
  await walk?.();
}

/**
 * Whether `dirPath`, below the verified lock directory, is a real directory
 * right now (never a symlink, which would lead outside it), and, given
 * `expected`, the same directory. Steps inside a gate or `recoveries/` run
 * only after this holds. `guard` runs right before the lookup, as before
 * every filesystem call below the lock directory (pm-jd2zim).
 */
async function isRealSubdirectory(dirPath: string | Buffer, guard: LockStepGuard, expected?: BigIntStats): Promise<boolean> {
  await guard?.();
  let stats: BigIntStats;
  try {
    stats = await fs.lstat(dirPath, { bigint: true });
  } catch {
    return false;
  }
  return stats.isDirectory() && (expected === undefined || (stats.dev === expected.dev && stats.ino === expected.ino));
}

/**
 * Remove `target` and, for a directory, everything below it, one awaited
 * operation at a time, running `walk` before each. Unlike a recursive
 * `fs.rm`, a failure leaves no child operation pending, so none can resolve a
 * descriptor path after the lock directory's binding is released and its
 * descriptor number reused. Every step inside a directory first proves it is
 * still the directory first seen, never a symlink put in its place, and an
 * `expected` identity restricts the removal to that directory. Returns
 * false when a filesystem step fails (an entry already gone counts as
 * removed); a guard refusal propagates.
 */
async function removeTreeSequentially(
  target: string | Buffer,
  walk: LockStepGuard,
  expected?: BigIntStats,
  ancestors: readonly GateAncestor[] = [],
): Promise<boolean> {
  await proveWithin(ancestors, walk);
  let stats: BigIntStats;
  try {
    stats = await fs.lstat(target, { bigint: true });
  } catch (error: unknown) {
    return isFileMissingError(error);
  }
  // Given the identity of the directory meant, anything else there is kept.
  if (expected !== undefined && (stats.dev !== expected.dev || stats.ino !== expected.ino)) return false;
  await proveWithin(ancestors, walk);
  if (!stats.isDirectory()) return attemptRemoval(() => fs.unlink(target));
  // An empty gate is removed without reading it, so one this process may
  // search but not list still goes; only a non-empty one is walked.
  try {
    await fs.rmdir(target);
    return true;
  } catch (error: unknown) {
    if (isFileMissingError(error)) return true;
    if (!isErrno(error, "ENOTEMPTY") && !isErrno(error, "EEXIST")) return false;
  }
  const within = [...ancestors, { path: target, stats }];
  await proveWithin(within, walk);
  // Names are kept as bytes, so a name that is not valid UTF-8 is removed too.
  let names: Buffer[];
  try {
    names = await fs.readdir(target, { encoding: "buffer" });
  } catch (error: unknown) {
    return isFileMissingError(error);
  }
  for (const name of names) {
    const child = Buffer.concat([Buffer.from(target), Buffer.from(path.sep), name]);
    if (!(await removeTreeSequentially(child, walk, undefined, within))) return false;
  }
  await proveWithin(ancestors, walk);
  return attemptRemoval(() => fs.rmdir(target));
}

async function attemptRemoval(remove: () => Promise<void>): Promise<boolean> {
  try {
    await remove();
    return true;
  } catch (error: unknown) {
    return isFileMissingError(error);
  }
}

/**
 * Remove this owner's gate. A guard that finds the lock directory replaced
 * leaves the gate in place, never reading or removing through the
 * replacement, and its refusal propagates: the operation the gate fenced
 * must not report success over a replaced directory. Dead-owner recovery
 * retires an abandoned gate later.
 */
async function releaseStaleCleanupGate(
  gatePath: string,
  token: string,
  guard: LockStepGuard,
): Promise<void> {
  let owner = await readStaleCleanupGateOwner(gatePath, guard);
  for (let attempt = 0; owner === undefined && attempt < 3; attempt += 1) {
    await sleepWithJitter(LOCK_WAIT_INITIAL_DELAY_MS);
    owner = await readStaleCleanupGateOwner(gatePath, guard);
  }
  if (!owner || owner.token !== token) {
    return;
  }
  await removeStaleCleanupGateDirectory(gatePath, guard);
}

/** File errors of a gate this process made, which no peer explains, whatever a later look at the lock finds. */
const ownGateFailures = new WeakSet<object>();

/**
 * Name this process as the owner of a gate, with its host also where its start
 * is unknown: a reader in another PID namespace must not take the PID for one of
 * its own and retire the gate, while one in the same namespace can.
 */
async function describeGateOwner(): Promise<StaleCleanupGateOwner> {
  const identity = await captureProcessIdentity();
  // Every write takes gates, so the host is read again only where the capture left it out.
  const host = identity.host_identity ?? (await readHostIdentity());
  return { ...identity, ...(host === null ? {} : { host_identity: host }), token: randomUUID() };
}

async function tryCreateStaleCleanupGate(
  gatePath: string,
  guard: LockStepGuard,
): Promise<StaleCleanupGateOwner | null> {
  await guard?.();
  try {
    await fs.mkdir(gatePath);
  } catch (error: unknown) {
    return contendedGate(error, gatePath);
  }
  // The gate's identity, taken while it is too young for any peer to reclaim,
  // so the owner write and a failed initialization's cleanup act only on the
  // directory this attempt made.
  await guard?.();
  let made: BigIntStats;
  try {
    made = await fs.lstat(gatePath, { bigint: true });
  } catch (error: unknown) {
    // Whose directory this is cannot be told, so nothing is removed: an
    // attempt can stall long enough for a peer to reclaim and replace it. An
    // ownerless gate expires and is reclaimed after the stale age.
    return contendedGate(error, gatePath);
  }
  const owner = await describeGateOwner();
  // A gate reclaimed and replaced while this attempt initialized belongs to
  // its new owner: contention, and nothing of it is touched.
  if (!(await isRealSubdirectory(gatePath, guard, made))) return null;
  // A lock directory replaced after the mkdir leaves the empty gate where it
  // was made, and the refusal propagates before anything is written through it.
  await guard?.();
  try {
    // Exclusive create: never through a planted file or symlink.
    await fs.writeFile(
      path.join(gatePath, STALE_CLEANUP_GATE_OWNER_FILE),
      `${JSON.stringify(owner)}\n`,
      { encoding: "utf8", flag: "wx" },
    );
  } catch (error: unknown) {
    // An owner already recorded there is someone else's, a gate that is gone was reclaimed, and one that replaced this
    // one has its own owner: contention.
    if (isErrno(error, "EEXIST") || isFileMissingError(error)) return null;
    await guard?.();
    let current: BigIntStats;
    try {
      current = await fs.lstat(gatePath, { bigint: true });
    } catch (lookup: unknown) {
      // Whose gate this is cannot be told any more, so the failed write alone decides, and nothing is removed.
      if (isFileMissingError(lookup) || (await isGateContention(error, gatePath))) return null;
      ownGateFailures.add(Object(error));
      throw error;
    }
    if (current.dev !== made.dev || current.ino !== made.ino) return null;
    // Nobody else had this gate, so the storage refused the write. A refused guard leaves the gate where it was made.
    await removeStaleCleanupGateDirectory(gatePath, guard, made);
    ownGateFailures.add(Object(error));
    throw error;
  }
  return owner;
}

/**
 * Atomically retain an eligible gate as recovery evidence. Its nonempty, generation-
 * specific destination is never removed: two recoverers observing the same dead
 * owner cannot move a replacement live gate after the first recovery wins.
 */
async function retireCleanupGateGeneration(
  gatePath: string,
  token: string,
  guard: LockStepGuard,
): Promise<boolean> {
  const recoveries = path.join(path.dirname(gatePath), "recoveries");
  const generation = createHash("sha256").update(token).digest("hex");
  await guard?.();
  const made = await ensureRecoveryDirectory(recoveries, guard);
  if (!made.ok) {
    await contendedGate(made.error, recoveries);
    return false;
  }
  // The observed owner may have released its gate before recovery. Re-read
  // after checking eligibility; only that same generation may be retired.
  if ((await readStaleCleanupGateOwner(gatePath, guard))?.token !== token)
    return false;
  if (!(await isRealSubdirectory(recoveries, guard))) return false;
  await guard?.();
  try {
    await fs.rename(gatePath, path.join(recoveries, `gate-${generation}`));
    return true;
  } catch (error: unknown) {
    // A competing recovery or a disappearance is contention; storage that keeps a dead owner's gate is not.
    await contendedGate(error, gatePath);
    return false;
  }
}

/**
 * Whether a local PID probe may decide about an owner that nothing has proven
 * dead. A recorded host must be verified: a probe cannot establish abandonment on
 * a foreign host, in another PID namespace, or when that evidence is denied. Only
 * an owner of this host that could not name its start leaves nothing else to ask.
 */
async function canProbeGateOwner({ host_identity: host, process_start_identity: start }: StaleCleanupGateOwner): Promise<boolean> {
  return host === undefined || (start === undefined && host === (await readHostIdentity()));
}

async function removeExpiredStaleCleanupGate(
  gatePath: string,
  guard: LockStepGuard,
): Promise<boolean> {
  let gateAgeMs: number;
  await guard?.();
  try {
    const stats = await fs.lstat(gatePath);
    gateAgeMs = Date.now() - stats.mtimeMs;
  } catch (error: unknown) {
    return isFileMissingError(error);
  }
  const owner = await readStaleCleanupGateOwner(gatePath, guard);
  if (owner === undefined) return false;
  if (owner !== null) {
    if ((await inspectProcessOwner(owner)) === "dead") {
      return retireCleanupGateGeneration(gatePath, owner.token, guard);
    }
    if (!(await canProbeGateOwner(owner))) return false;
  }
  if (gateAgeMs <= STALE_CLEANUP_GATE_STALE_MS) return false;
  if (
    owner !== null &&
    (await isProcessIdentityAlive(
      owner,
      gateAgeMs,
      // Age cannot prove that a live, unverifiable process abandoned its gate.
      // It could still release after our token check and admit a replacement.
      Number.POSITIVE_INFINITY,
    ))
  ) {
    return false;
  }
  if (owner !== null) return retireCleanupGateGeneration(gatePath, owner.token, guard);
  return removeStaleCleanupGateDirectory(gatePath, guard);
}

/**
 * Fence lock publication, release and garbage collection under one cleanup
 * owner. `guard` runs before each pathname step of the gate (see
 * {@link LockStepGuard}); a refusal it raises while acquiring propagates,
 * and while releasing leaves the gate in place.
 */
export async function acquireStaleCleanupGate(
  lockPath: string,
  _id: string,
  guard?: () => Promise<void>,
): Promise<(() => Promise<void>) | null> {
  const gatePath = `${lockPath}${STALE_CLEANUP_GATE_SUFFIX}`;
  const owner = await tryCreateStaleCleanupGate(gatePath, guard);
  if (owner !== null) {
    return async () => releaseStaleCleanupGate(gatePath, owner.token, guard);
  }
  if (!(await removeExpiredStaleCleanupGate(gatePath, guard))) {
    return null;
  }
  const recoveredOwner = await tryCreateStaleCleanupGate(gatePath, guard);
  if (recoveredOwner === null) {
    return null;
  }
  return async () => releaseStaleCleanupGate(gatePath, recoveredOwner.token, guard);
}

/**
 * Make the lock directory's `recoveries/` child. Never recursive: a lock
 * directory removed since its last check is not recreated. An existing real
 * directory is reused, inspected only after `guard` passes; anything else is
 * a failure carrying the native error. A guard refusal propagates.
 */
async function ensureRecoveryDirectory(
  directory: string,
  guard: LockStepGuard,
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  try {
    await fs.mkdir(directory);
    return { ok: true };
  } catch (error: unknown) {
    if (!isErrno(error, "EEXIST")) return { ok: false, error };
    await guard?.();
    try {
      if ((await fs.lstat(directory)).isDirectory()) return { ok: true };
    } catch (inspectionError: unknown) {
      return { ok: false, error: inspectionError };
    }
    return { ok: false, error };
  }
}

/**
 * Retain an immutable local audit of early-recovery intent before removing
 * the observed owner. `guard` runs before the directory is made and before
 * the audit is written.
 */
export async function recordDeadLockRecovery(
  lockPath: string,
  raw: string,
  guard?: () => Promise<void>,
): Promise<void> {
  const directory = path.join(path.dirname(lockPath), "recoveries");
  await guard?.();
  const made = await ensureRecoveryDirectory(directory, guard);
  if (!made.ok) throw made.error;
  if (!(await isRealSubdirectory(directory, guard))) {
    throw Object.assign(new Error(`Recovery directory is not a directory: ${directory}`), { code: "ENOTDIR" });
  }
  await guard?.();
  await fs.writeFile(
    path.join(directory, `${randomUUID()}.json`),
    `${JSON.stringify({
      event: "owner_dead_recovery_attempt",
      recorded_at: nowIso(),
      lock: JSON.parse(raw) as unknown,
    })}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
}

/**
 * Remove a stale or dead-owner lock under the cleanup gate. Every step goes
 * through the directory bound for this attempt, and the tracker path must
 * still name that directory before the gate, the read and the unlink, so a
 * directory replaced since the attempt began refuses with lock_path_unsafe
 * instead of reclaiming through the replacement (pm-jd2zim).
 */
async function removeConfirmedStaleLock(params: {
  directory: ConfinedLockDirectory;
  lockPath: string;
  id: string;
  ttlSeconds: number;
  respectOwner?: AcquireLockOptions["respectOwner"];
  force: boolean;
  forceRequiredForStaleLock: boolean;
  staleRemovals: number;
  waitBudgetMs: number;
  startedAtMs: number;
  fallbackLockInfo: LockReadResult;
}): Promise<StaleLockRemovalResult> {
  const { directory } = params;
  const entryPath = directory.entryPath(path.basename(params.lockPath));
  await directory.assertStillConfined();
  const releaseCleanupGate = await acquireStaleCleanupGate(
    entryPath,
    params.id,
    directory.assertStepConfined,
  );
  if (releaseCleanupGate === null) {
    return {
      lockInfo: params.fallbackLockInfo,
      shouldRetryCreate: false,
      staleRemovalCounted: false,
    };
  }
  try {
    await directory.assertStillConfined();
    const currentLockInfo = await readLockInfo(params.lockPath, true, entryPath);
    if (
      currentLockInfo.info === null &&
      currentLockInfo.warnings.length === 0
    ) {
      return {
        lockInfo: currentLockInfo,
        shouldRetryCreate: true,
        staleRemovalCounted: false,
      };
    }
    const ownerDead = await isConfirmedDeadLock(currentLockInfo.info);
    if (!(await isReplaceableLock(currentLockInfo, entryPath, params))) {
      return {
        lockInfo: currentLockInfo,
        shouldRetryCreate: false,
        staleRemovalCounted: false,
      };
    }
    await throwIfStaleLockNeedsForce(
      params.id,
      params.lockPath,
      currentLockInfo,
      params.force || ownerDead,
      params.forceRequiredForStaleLock,
    );
    if (params.staleRemovals >= MAX_STALE_LOCK_REMOVALS) {
      throw await buildLockConflictError(
        params.lockPath,
        params.id,
        currentLockInfo,
        performance.now() - params.startedAtMs,
      );
    }
    if (ownerDead)
      await recordDeadLockRecovery(
        entryPath,
        JSON.stringify(currentLockInfo.info),
        directory.assertStepConfined,
      );
    await directory.assertStillConfined();
    return {
      lockInfo: currentLockInfo,
      shouldRetryCreate: await unlinkLockWithHook(
        entryPath,
        "lock:stale_remove",
        params.lockPath,
      ),
      staleRemovalCounted: true,
    };
  } finally {
    await releaseCleanupGate();
  }
}

/** The refusal of a lock whose storage failed, naming the tracker path in place of the descriptor path. */
function acquisitionRefusal(directory: ConfinedLockDirectory | null, lockPath: string, id: string, cause: unknown): PmCliError {
  const native = directory === null ? cause : directory.restate(cause);
  const message = toErrorMessage(native);
  return buildLockStorageError(id, lockPath, `Failed to acquire lock for ${id}: ${directory === null ? message : directory.describe(message)}`, native);
}

/**
 * Let only genuine contention reach the wait loop: confinement refusals pass
 * through unchanged, other failures become a generic acquisition error, and a
 * symlinked lock entry refuses instead of being waited on as a peer's lock.
 * Without a bound directory (its verification failed) nothing is contention.
 * Returns the directory the wait loop reads through.
 */
async function assertLockCreateContention(
  error: unknown,
  directory: ConfinedLockDirectory | null,
  pmRoot: string,
  lockPath: string,
  id: string,
): Promise<ConfinedLockDirectory> {
  if (error instanceof PmCliError && error.code === LOCK_PATH_UNSAFE_CODE)
    throw error;
  const acquisitionFailure = (cause: unknown): PmCliError =>
    acquisitionRefusal(directory, lockPath, id, cause);
  if (directory === null) throw acquisitionFailure(error);
  // An unbound directory replaced since the create is refused here, before
  // anything inspects the replacement.
  await directory.assertStepConfined();
  const entryPath = directory.entryPath(path.basename(lockPath));
  if (ownGateFailures.has(Object(error)) || !(await isLockCreateContention(error, entryPath))) {
    throw acquisitionFailure(error);
  }
  // The classification probed by path; walk again before the next probe.
  await directory.assertStepConfined();
  try {
    await assertLockEntryNotSymlink(pmRoot, lockPath, id, entryPath);
  } catch (inspectionError: unknown) {
    if (inspectionError instanceof PmCliError) throw inspectionError;
    throw acquisitionFailure(inspectionError);
  }
  return directory;
}

/** Public contract for test only, shared by SDK and presentation-layer consumers. */
export const _testOnly = {
  parseLockInfo,
  readLockInfo,
  isErrno,
  isLockCreateContention,
  isGateContention,
  buildLockPayload,
  isStaleLock,
  lockOwnerSuffix,
  resolveLockWaitMs,
  lockGenerationKey,
  parseLinuxProcessStartIdentity,
  readProcessStartIdentity,
  acquireStaleCleanupGate,
  removeConfirmedStaleLock,
  removeStaleCleanupGateDirectory,
  readStaleCleanupGateOwner,
  retireCleanupGateGeneration,
  tryCreateStaleCleanupGate,
};

/** A held tracker lock whose commits can be fenced against a lost lease. */
export interface LockLease {
  /** Release the lock if this writer still owns it; idempotent for peers' locks. */
  release: () => Promise<void>;
  /**
   * Run `commit` only while this lease still owns its lock generation. A lease
   * that expired and was taken over (or released) refuses with `lock_lost` and
   * never runs `commit`. Extension lock overrides own their lifecycle, so their
   * leases run `commit` unfenced.
   */
  fence: <T>(commit: () => Promise<T>) => Promise<T>;
}

/** Positional lock policy shared by acquireLock and acquireLockLease. */
export type AcquireLockOptions = {
  /** Allow lock acquisition to initialize missing lock directories. */
  createParentDirectories?: boolean;
  /** Ceiling on the effective retry budget, including PM_LOCK_WAIT_MS. */
  maxWaitMs?: number;
  /**
   * How the wait budget is spent. "total" (default) refuses once the budget
   * elapses. "progress" treats it as a no-progress window that every observed
   * owner handoff restarts, bounded by maxWaitMs or LOCK_PROGRESS_MAX_WAIT_MS.
   */
  waitPolicy?: "total" | "progress";
  /**
   * Whose time another owner's lease runs on. Without it, the TTL given here
   * decides, however long that owner asked for. "lease" also waits until the
   * TTL the owner recorded has passed, where that is longer. `true` further
   * leaves the lease alone while its process is known to run, for maintenance
   * that can come back later. A proven dead owner is replaced at once by each.
   */
  respectOwner?: boolean | "lease";
};

/**
 * Acquire a token-owned tracker lock with bounded contention waiting and
 * explicit stale-owner policy. Proven same-host original-process death permits
 * automatic early recovery; unverifiable owners retain TTL policy.
 * Background consumers may disable creation of
 * parent directories so acquiring or retrying a lock cannot revive removed
 * storage. An explicit maxWaitMs caps contention retries even when the process
 * environment requests a longer wait. Extension overrides receive that ceiling
 * and retain responsibility for their own lifecycle.
 */
export async function acquireLock(
  pmRoot: string,
  id: string,
  ttlSeconds: number,
  owner: string,
  force = false,
  forceRequiredForStaleLock = true,
  waitMs?: number,
  options: AcquireLockOptions = {},
): Promise<() => Promise<void>> {
  const lease = await acquireLockLease(
    pmRoot,
    id,
    ttlSeconds,
    owner,
    force,
    forceRequiredForStaleLock,
    waitMs,
    options,
  );
  return lease.release;
}

/**
 * Acquire a lock as a fenceable lease. With `waitPolicy: "progress"` the wait
 * budget is a no-progress window: every observed owner handoff restarts it, so a
 * queue of live writers drains instead of failing at a fixed deadline, while a
 * stalled owner still refuses after the configured budget. Without an explicit
 * maxWaitMs such a wait is bounded by LOCK_PROGRESS_MAX_WAIT_MS (or the budget
 * itself when larger). The default "total" policy keeps a fixed total budget.
 */
export async function acquireLockLease(
  pmRoot: string,
  id: string,
  ttlSeconds: number,
  owner: string,
  force = false,
  forceRequiredForStaleLock = true,
  waitMs?: number,
  options: AcquireLockOptions = {},
): Promise<LockLease> {
  const maxWaitMs = parseNonNegativeIntegerWaitMs(options.maxWaitMs);
  const lockOverride = await runActiveServiceOverride("lock_acquire", {
    pm_root: pmRoot,
    id,
    ttl_seconds: ttlSeconds,
    owner,
    force,
    force_required_for_stale_lock: forceRequiredForStaleLock,
    ...(maxWaitMs === undefined ? {} : { max_wait_ms: maxWaitMs }),
  });
  if (lockOverride.handled) {
    const release = runAsExtensionCallback(() => resolveLockOverrideRelease(lockOverride.result));
    if (release) {
      return {
        release: async () => {
          await runAsExtensionCallback(async () => { await release(); });
          await runActiveServiceOverride("lock_release", {
            pm_root: pmRoot,
            id,
            owner,
          });
        },
        fence: (commit) => commit(),
      };
    }
  }

  const lockPath = getLockPath(pmRoot, id);
  const waitBudgetMs = cappedLockWaitMs(waitMs, maxWaitMs);
  const totalCeilingMs = resolveLockWaitCeilingMs(
    waitBudgetMs,
    maxWaitMs,
    options.waitPolicy,
  );
  const waitTracker = createLockWaitTracker(waitBudgetMs, totalCeilingMs);
  const startedAtMs = waitTracker.startedAtMs;
  let staleRemovals = 0;
  let backoffMs = LOCK_WAIT_INITIAL_DELAY_MS;
  const token = randomUUID();

  for (;;) {
    // Each attempt binds the verified lock directory; its create, contention
    // read and stale reclaim all act through that binding (pm-jd2zim).
    let directory: ConfinedLockDirectory | null = null;
    let waitMs: number;
    try {
      directory = await openAcquisitionDirectory(
        pmRoot,
        lockPath,
        id,
        options.createParentDirectories !== false,
      );
      const acquiredAt = await createLockFile(
        directory,
        pmRoot,
        lockPath,
        id,
        owner,
        ttlSeconds,
        token,
      );
      const lease = { owner, token, acquiredAt, ttlSeconds };
      return {
        release: async () => {
          await releaseOwnedLock(lockPath, id, owner, token);
          await runActiveServiceOverride("lock_release", {
            pm_root: pmRoot,
            id,
            owner,
          });
        },
        fence: (commit) => fenceOwnedLock(lockPath, id, lease, commit),
      };
    } catch (error: unknown) {
      const bound = await assertLockCreateContention(
        error,
        directory,
        pmRoot,
        lockPath,
        id,
      );
      const entryPath = bound.entryPath(path.basename(lockPath));
      await bound.assertStepConfined();
      let lockInfo = await readLockInfo(lockPath, true, entryPath);
      if (await isReplaceableLock(lockInfo, entryPath, { ttlSeconds, respectOwner: options.respectOwner, force })) {
        // Native errors name the tracker path, not the descriptor path.
        const staleRemoval = await removeConfirmedStaleLock({
          directory: bound,
          lockPath,
          id,
          ttlSeconds,
          respectOwner: options.respectOwner,
          force,
          forceRequiredForStaleLock,
          staleRemovals,
          waitBudgetMs,
          startedAtMs,
          fallbackLockInfo: lockInfo,
        }).catch((reclaimError: unknown) => {
          throw fileErrorCode(reclaimError) === undefined ? bound.restate(reclaimError) : acquisitionRefusal(bound, lockPath, id, reclaimError);
        });
        lockInfo = staleRemoval.lockInfo;
        if (staleRemoval.staleRemovalCounted) {
          staleRemovals += 1;
        }
        if (staleRemoval.shouldRetryCreate) {
          continue;
        }
      }
      const observation = waitTracker.observe(lockInfo);
      if (observation.exhausted) {
        throw await buildLockConflictError(
          lockPath,
          id,
          lockInfo,
          waitBudgetMs === 0 ? 0 : observation.elapsedMs,
          observation.ownerHandoffs,
        );
      }
      waitMs = Math.min(backoffMs, observation.remainingMs);
    } finally {
      await directory?.close();
    }
    // The binding is released before the wait; the next attempt binds afresh.
    await sleepWithJitter(waitMs);
    backoffMs = Math.min(backoffMs * 2, LOCK_WAIT_MAX_DELAY_MS);
  }
}
