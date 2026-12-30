/**
 * @module sdk/workspace-snapshot
 *
 * Creates and restores content-addressed snapshots of authoritative tracker
 * state while excluding clone-local caches, locks, and recovery journals.
 */
import crypto from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import { isFileMissingError, writeFileAtomic } from "../core/fs/fs-utils.js";
import { packageJsonNamesPmCli } from "../core/packages/root.js";
import { appendWorkspaceAuditEvent } from "../core/history/workspace-history.js";
import { waitForStaleCleanupGate } from "../core/lock/lock.js";
import { getLockPath, WORKSPACE_SNAPSHOT_FOLDER } from "../core/store/paths.js";
import { EXIT_CODE } from "../core/shared/constants.js";
import { PmCliError } from "../core/shared/errors.js";
import { withHostEnvironmentBoundary } from "./environment/host-environment-errors.js";
import { acquireCoordinatorLease, WORKSPACE_TRANSACTION_LOCK_ID } from "./transactions/journal-store.js";

/** Current content-addressed workspace snapshot manifest schema identifier. */
export const SNAPSHOT_SCHEMA =
  "https://schema.unbrained.dev/pm/workspace-snapshot/v1";
/** Workspace snapshot action tokens accepted by the SDK and CLI dispatcher. */
export const WORKSPACE_SNAPSHOT_ACTIONS = [
  "create",
  "list",
  "inspect",
  "restore",
  "delete",
] as const;
const EXCLUDED_ROOT_NAMES = new Set([
  "checkpoints",
  "locks",
  "runtime",
  "search",
  "transactions",
]);
const SNAPSHOT_TARGET_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const SNAPSHOT_HOST_FAULT_CODES = {
  capacity: { code: "workspace_snapshot_storage_exhausted" },
  permission: { code: "workspace_snapshot_permission_denied" },
  resource: { code: "workspace_snapshot_resource_exhausted" },
} as const;

/** Filesystem operations required by atomic snapshot publish and restore swaps. */
export interface WorkspaceSnapshotAtomicOperations {
  /** Rename one filesystem entry atomically. */
  renameEntry: (source: string, target: string) => Promise<void>;
  /** Remove one filesystem entry recursively. */
  removeEntry: (target: string) => Promise<void>;
}

const DEFAULT_ATOMIC_OPERATIONS: WorkspaceSnapshotAtomicOperations = {
  renameEntry: rename,
  removeEntry: async (target) => {
    await rm(target, { recursive: true, force: true });
  },
};

/** Keeps one workspace writer lease current while a long restore is active. */
class WorkspaceLockHeartbeat {
  private readonly lockPath: string;
  private readonly owner: string;
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private refresh: Promise<void> | undefined;
  private failure: unknown;

  /** Capture the exact lock identity and derive a sub-TTL renewal interval. */
  constructor(lockPath: string, owner: string, ttlSeconds: number) {
    this.lockPath = lockPath;
    this.owner = owner;
    this.intervalMs = Math.max(10, Math.floor((ttlSeconds * 1_000) / 3));
  }

  /** Begin renewing the lock without keeping the process alive on its own. */
  start(): void {
    this.scheduleRenewal();
    this.timer = setInterval(() => {
      this.scheduleRenewal();
    }, this.intervalMs);
    this.timer.unref();
  }

  /** Force and await one owned renewal so callers can establish a fresh lease boundary. */
  async refreshNow(): Promise<void> {
    this.scheduleRenewal();
    await this.refresh;
    this.assertHealthy();
  }

  /** Fail the restore before activation when lease ownership was lost. */
  assertHealthy(): void {
    if (this.failure !== undefined) {
      throw new Error("Workspace snapshot restore lost its writer lock", {
        cause: this.failure,
      });
    }
  }

  /** Stop future renewals and await the last in-flight atomic write. */
  async stop(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    await this.refresh;
    this.assertHealthy();
  }

  /** Serialize renewal attempts and retain the first ownership failure. */
  private scheduleRenewal(): void {
    if (this.refresh !== undefined || this.failure !== undefined) return;
    this.refresh = this.renew()
      .catch((error: unknown) => {
        this.failure = error;
      })
      .finally(() => {
        this.refresh = undefined;
      });
  }

  /**
   * Atomically refresh only the lock still owned by this process and actor.
   * The check and the write run under the lock's cleanup gate, which takeover
   * also holds, so a renewal can never republish a lock another writer took.
   */
  private async renew(): Promise<void> {
    const releaseGate = await waitForStaleCleanupGate(
      this.lockPath,
      WORKSPACE_TRANSACTION_LOCK_ID,
    );
    if (releaseGate === null) {
      throw new Error("Workspace writer lock cleanup gate stayed held");
    }
    try {
      const parsed = JSON.parse(await readFile(this.lockPath, "utf8")) as unknown;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        throw new Error("Workspace writer lock has invalid structure");
      }
      const lock = parsed as Record<string, unknown>;
      if (
        lock.id !== WORKSPACE_TRANSACTION_LOCK_ID ||
        lock.owner !== this.owner ||
        lock.pid !== process.pid
      ) {
        throw new Error("Workspace writer lock ownership changed");
      }
      await writeFileAtomic(
        this.lockPath,
        `${JSON.stringify(
          { ...lock, created_at: new Date().toISOString() },
          null,
          2,
        )}\n`,
      );
    } finally {
      await releaseGate();
    }
  }
}

/** Internal heartbeat constructor exposed only for deterministic lock tests. */
export const _testOnlyWorkspaceSnapshot = {
  WorkspaceLockHeartbeat,
  withSnapshotFilesystemGuard,
};

/** Immutable manifest stored with every content-addressed snapshot object. */
export interface WorkspaceSnapshotManifest {
  /** Versioned snapshot schema identifier. */
  schema: typeof SNAPSHOT_SCHEMA;
  /** SHA-256 identity derived from sorted paths and file bytes. */
  fingerprint: string;
  /**
   * Folders of installed packages that held the link to pm which an install
   * creates. Where the link leads is no content of the tracker, that a package has
   * one is: it counts for the fingerprint, and a restore links the package again.
   */
  linked_packages?: string[];
  /** Sorted authoritative tracker-relative file paths. */
  files: readonly string[];
  /** Total authoritative payload size in bytes. */
  bytes: number;
}

/** Named reference returned by snapshot list operations. */
export interface WorkspaceSnapshotReference {
  /** Human-authored stable reference name. */
  name: string;
  /** Referenced content fingerprint. */
  fingerprint: string;
}

/** Snapshot create outcome, including whether the object was deduplicated. */
export interface CreateWorkspaceSnapshotResult {
  /** Immutable manifest for the captured state. */
  manifest: WorkspaceSnapshotManifest;
  /** Optional named reference updated by the operation. */
  name?: string;
  /** True when an identical content object already existed. */
  deduplicated: boolean;
}

/** Exact destructive impact computed before a workspace snapshot restore. */
export interface WorkspaceSnapshotRestorePlan {
  /** Target snapshot fingerprint. */
  target_fingerprint: string;
  /** Fingerprint of the authoritative state that would be replaced. */
  current_fingerprint: string;
  /** Authoritative files whose bytes differ between current and target state. */
  changed_file_count: number;
  /** Current authoritative files absent from the target snapshot. */
  removed_file_count: number;
  /** Target authoritative files absent from current state. */
  added_file_count: number;
  /** Folders of packages that have the link to pm in only one of the two states. */
  changed_package_links: readonly string[];
  /** Current item documents absent from the target snapshot. */
  removed_item_count: number;
  /** History streams absent from, or shorter in, the target snapshot. */
  affected_history_stream_count: number;
  /** History entries that the target snapshot does not retain. */
  removed_history_entry_count: number;
  /** Per-stream evidence for history reductions. */
  affected_history_streams: readonly WorkspaceSnapshotHistoryImpact[];
  /** True when applying the plan changes authoritative state. */
  changes_authoritative_state: boolean;
}

/** One history stream whose retained entry count would decrease on restore. */
export interface WorkspaceSnapshotHistoryImpact {
  /** Tracker-relative history stream path. */
  path: string;
  /** Entry count in current authoritative state. */
  current_entries: number;
  /** Entry count in the target snapshot, or zero when the stream is absent. */
  target_entries: number;
  /** Entries no longer present after applying the target snapshot. */
  removed_entries: number;
}

/** Options for a guarded, audited workspace snapshot restore. */
export interface RestoreWorkspaceSnapshotOptions {
  /** Explicit destructive-operation confirmation. */
  force?: boolean;
  /** Actor recorded on the durable workspace audit event. */
  author?: string;
  /** Optional human-readable restore rationale. */
  message?: string;
  /** Workspace-writer and audit lock time-to-live in seconds. */
  lockTtlSeconds?: number;
  /** Maximum workspace-writer and audit lock wait in milliseconds. */
  lockWaitMs?: number;
}

/** Result of an audited and reversible workspace snapshot restore. */
export interface RestoreWorkspaceSnapshotResult {
  /** Immutable target manifest that supplied the restored payload. */
  manifest: WorkspaceSnapshotManifest;
  /** Exact impact accepted by the caller. */
  plan: WorkspaceSnapshotRestorePlan;
  /** Recovery object containing the complete pre-restore authoritative state. */
  recovery_fingerprint: string;
  /** Workspace audit stream receiving the restore event. */
  audit_history_path: string;
  /** Stable audit operation appended after staging and before activation. */
  audit_operation: "workspace_snapshot_restore";
}

/** The folder of an installed package. */
const PACKAGE_FOLDER = /^extensions\/(?!\.{1,2}$)[^/\\]+$/u;
/** The link to the running pm that `pm package install` puts into the folder of a package. */
const PACKAGE_LINK = "/node_modules/@unbrained/pm-cli";

/** Whether a link leads to nothing, unlike one that cannot be followed, such as a link to itself. */
function isMissing(target: string): boolean {
  try {
    return statSync(target, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false;
  }
}

/** The package an install linked to pm with this link; undefined for a link that leads to anything else. */
function linkedPackageOf(root: string, entry: string): string | undefined {
  const folder = entry.endsWith(PACKAGE_LINK) ? entry.slice(0, -PACKAGE_LINK.length) : "";
  const target = path.join(root, entry);
  if (!PACKAGE_FOLDER.test(folder)) return undefined;
  // The pm of the install can be gone since, for example after an update into another folder. A restore repairs the link.
  return isMissing(target) || packageJsonNamesPmCli(path.join(target, "package.json")) ? folder : undefined;
}

/** Refuse a link that somebody placed in the tracker: its target is no part of the snapshot. */
function snapshotSymbolicLinkError(entry: string): PmCliError {
  const required = `Replace the link ${entry} with the file or folder it leads to, or remove it, then create the snapshot again.`;
  return new PmCliError(`Workspace snapshots reject symbolic links: ${entry}`, EXIT_CODE.CONFLICT, {
    code: "workspace_snapshot_symbolic_link",
    required,
    why: "A snapshot holds the content of the tracker, and a restore could not bring back what lies outside it.",
    nextSteps: [required],
  });
}

async function collectAuthoritativeFiles(
  root: string,
  linkedPackages: string[],
  relative = "",
): Promise<string[]> {
  const entries = await readdir(path.join(root, relative), {
    withFileTypes: true,
  });
  const files: string[] = [];
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    if (relative.length === 0 && EXCLUDED_ROOT_NAMES.has(entry.name)) {
      continue;
    }
    const entryRelative = path.posix.join(
      relative.replaceAll(path.sep, "/"),
      entry.name,
    );
    if (entry.isSymbolicLink()) {
      const linkedPackage = linkedPackageOf(root, entryRelative);
      if (linkedPackage === undefined) throw snapshotSymbolicLinkError(entryRelative);
      linkedPackages.push(linkedPackage);
      continue;
    }
    if (entry.isDirectory()) {
      files.push(...(await collectAuthoritativeFiles(root, linkedPackages, entryRelative)));
    } else if (entry.isFile()) {
      files.push(entryRelative);
    } else {
      throw new Error(
        `Workspace snapshots reject unsupported filesystem entries: ${entryRelative}`,
      );
    }
  }
  return files;
}

async function buildManifest(
  pmRoot: string,
): Promise<{ manifest: WorkspaceSnapshotManifest; contents: Buffer[] }> {
  const linkedPackages: string[] = [];
  const files = await collectAuthoritativeFiles(pmRoot, linkedPackages);
  const hash = crypto.createHash("sha256");
  const contents: Buffer[] = [];
  let bytes = 0;
  for (const file of files) {
    const content = await readFile(path.join(pmRoot, file));
    contents.push(content);
    bytes += content.byteLength;
    hash.update(file);
    hash.update("\0");
    hash.update(String(content.byteLength));
    hash.update("\0");
    hash.update(content);
  }
  // No path starts with a null byte, so this is never read as one more file.
  for (const folder of linkedPackages) hash.update(`\0link\0${folder}\0`);
  const fingerprint = hash.digest("hex");
  return {
    manifest: {
      schema: SNAPSHOT_SCHEMA,
      fingerprint,
      ...(linkedPackages.length === 0 ? {} : { linked_packages: linkedPackages }),
      files,
      bytes,
    },
    contents,
  };
}

function lineCount(content: Buffer | undefined): number {
  if (content === undefined || content.byteLength === 0) {
    return 0;
  }
  return content
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0).length;
}

async function snapshotContents(
  root: string,
  files: readonly string[],
): Promise<Map<string, Buffer>> {
  const contents = new Map<string, Buffer>();
  for (let offset = 0; offset < files.length; offset += 32) {
    const batch = files.slice(offset, offset + 32);
    const entries = await Promise.all(
      batch.map(
        async (file) => [file, await readFile(path.join(root, file))] as const,
      ),
    );
    for (const [file, content] of entries) contents.set(file, content);
  }
  return contents;
}

function validateSnapshotTarget(target: string): void {
  if (!SNAPSHOT_TARGET_PATTERN.test(target)) {
    throw new PmCliError(
      "Snapshot names and fingerprints must use lowercase letters, digits, dots, underscores, or hyphens",
      EXIT_CODE.USAGE,
      {
        code: "invalid_workspace_snapshot_target",
        required:
          "Provide a non-empty lowercase snapshot name or 64-character hexadecimal fingerprint.",
        why: "Snapshot targets are used as portable reference filenames and content identities.",
        examples: [
          "pm workspace snapshot list --json",
          "pm workspace snapshot inspect baseline --json",
        ],
        nextSteps: [
          "List available snapshots, then retry with a returned name or fingerprint.",
        ],
        recovery: {
          suggested_retry: "pm workspace snapshot list --json",
        },
      },
    );
  }
}

/**
 * Runs a bounded snapshot filesystem stage, converting host environment faults
 * into declared refusals.
 *
 * The operation label is a fixed identifier, never a path: snapshot failures
 * are reported without disclosing workspace topology.
 */
async function withSnapshotFilesystemGuard<T>(
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  return withHostEnvironmentBoundary(`workspace_snapshot_${operation}`, run, {
    codes: {
      capacity: SNAPSHOT_HOST_FAULT_CODES.capacity.code,
      permission: SNAPSHOT_HOST_FAULT_CODES.permission.code,
      resource: SNAPSHOT_HOST_FAULT_CODES.resource.code,
    },
    why: "Snapshot create and restore copy authoritative tracker state before activation, so the stage needs capacity and write access up front.",
    nextSteps: [
      "Reclaim rebuildable tracker cache space with pm gc, then retry.",
    ],
    suggestedRetry: "pm gc --json",
  });
}

function snapshotStore(pmRoot: string): string {
  return path.join(pmRoot, WORKSPACE_SNAPSHOT_FOLDER);
}

function workspaceSnapshotNotFound(target: string): PmCliError {
  return new PmCliError(
    `Unknown workspace snapshot: ${target}`,
    EXIT_CODE.NOT_FOUND,
    {
      code: "workspace_snapshot_not_found",
      required: "Use a snapshot name or fingerprint returned by snapshot list.",
      why: "The requested reference or immutable snapshot object does not exist.",
      examples: ["pm workspace snapshot list --json"],
      nextSteps: ["List available snapshots and retry with an exact target."],
      recovery: { suggested_retry: "pm workspace snapshot list --json" },
    },
  );
}

async function readSnapshotJson<T>(file: string, target: string): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (error: unknown) {
    if (isFileMissingError(error)) {
      throw workspaceSnapshotNotFound(target);
    }
    throw error;
  }
}

async function removeSnapshotEntry(
  entry: string,
  target: string,
  recursive: boolean,
): Promise<void> {
  try {
    await rm(entry, { recursive });
  } catch (error: unknown) {
    if (isFileMissingError(error)) {
      throw workspaceSnapshotNotFound(target);
    }
    throw error;
  }
}

/**
 * Publish a prepared immutable object, treating a concurrent winning publish
 * as successful deduplication.
 */
export async function publishWorkspaceSnapshotObject(
  temporaryRoot: string,
  objectRoot: string,
  operations: WorkspaceSnapshotAtomicOperations = DEFAULT_ATOMIC_OPERATIONS,
): Promise<boolean> {
  try {
    await operations.renameEntry(temporaryRoot, objectRoot);
    return false;
  } catch (error: unknown) {
    if (
      !(
        error instanceof Error &&
        "code" in error &&
        (error.code === "EEXIST" || error.code === "ENOTEMPTY")
      )
    ) {
      throw error;
    }
    await operations.removeEntry(temporaryRoot);
    return true;
  }
}

/** Activate a staged tracker root, run a post-activation hook, and restore the backup if activation fails. */
async function swapWorkspaceSnapshotRootWithActivation(
  staging: string,
  pmRoot: string,
  backup: string,
  operations: WorkspaceSnapshotAtomicOperations,
  afterActivation?: () => Promise<void>,
): Promise<void> {
  await operations.renameEntry(pmRoot, backup);
  try {
    await operations.renameEntry(staging, pmRoot);
    await afterActivation?.();
  } catch (error: unknown) {
    await operations.renameEntry(backup, pmRoot);
    await operations.removeEntry(staging);
    throw error;
  }
  await operations.removeEntry(backup);
}

/** Activate a staged tracker root and restore the backup if activation fails. */
export async function swapWorkspaceSnapshotRoot(
  staging: string,
  pmRoot: string,
  backup: string,
  operations: WorkspaceSnapshotAtomicOperations = DEFAULT_ATOMIC_OPERATIONS,
): Promise<void> {
  await swapWorkspaceSnapshotRootWithActivation(
    staging,
    pmRoot,
    backup,
    operations,
  );
}

async function resolveSnapshotFingerprint(
  pmRoot: string,
  target: string,
): Promise<string> {
  validateSnapshotTarget(target);
  if (/^[a-f0-9]{64}$/.test(target)) {
    return target;
  }
  const reference = await readSnapshotJson<WorkspaceSnapshotReference>(
    path.join(snapshotStore(pmRoot), "refs", `${target}.json`),
    target,
  );
  return reference.fingerprint;
}

/** Capture authoritative tracker state as a deduplicated immutable object. */
export async function createWorkspaceSnapshot(
  pmRoot: string,
  options: { name?: string } = {},
): Promise<CreateWorkspaceSnapshotResult> {
  if (options.name !== undefined) {
    validateSnapshotTarget(options.name);
    if (/^[a-f0-9]{64}$/.test(options.name)) {
      throw new PmCliError(
        "Snapshot names must not be 64-character lowercase hexadecimal fingerprints",
        EXIT_CODE.USAGE,
        {
          code: "workspace_snapshot_name_reserved_fingerprint",
          required:
            "Choose a human-readable reference name that cannot be mistaken for a content fingerprint.",
          why: "Exact 64-character hexadecimal values address immutable objects.",
          examples: ["pm workspace snapshot create baseline --json"],
          nextSteps: ["Retry with a shorter descriptive snapshot name."],
        },
      );
    }
  }
  const { manifest, contents } = await buildManifest(pmRoot);
  const store = snapshotStore(pmRoot);
  const objectRoot = path.join(store, "objects", manifest.fingerprint);
  let deduplicated = false;
  try {
    const objectStat = await lstat(objectRoot);
    deduplicated = objectStat.isDirectory();
  } catch (error: unknown) {
    if (
      !(error instanceof Error && "code" in error && isFileMissingError(error))
    ) {
      throw error;
    }
  }
  if (!deduplicated) {
    const temporaryRoot = path.join(
      store,
      "objects",
      `.create-${process.pid}-${crypto.randomUUID()}`,
    );
    await withSnapshotFilesystemGuard("create_object", async () => {
      await mkdir(path.join(temporaryRoot, "files"), { recursive: true });
      for (const [index, file] of manifest.files.entries()) {
        const target = path.join(temporaryRoot, "files", file);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, contents[index]);
      }
      await writeFile(
        path.join(temporaryRoot, "manifest.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8",
      );
      await mkdir(path.dirname(objectRoot), { recursive: true });
    });
    deduplicated = await publishWorkspaceSnapshotObject(
      temporaryRoot,
      objectRoot,
    );
  }
  if (options.name !== undefined) {
    const reference: WorkspaceSnapshotReference = {
      name: options.name,
      fingerprint: manifest.fingerprint,
    };
    const refsRoot = path.join(store, "refs");
    await mkdir(refsRoot, { recursive: true });
    const temporaryRef = path.join(
      refsRoot,
      `.ref-${process.pid}-${crypto.randomUUID()}`,
    );
    await writeFile(
      temporaryRef,
      `${JSON.stringify(reference, null, 2)}\n`,
      "utf8",
    );
    await rename(temporaryRef, path.join(refsRoot, `${options.name}.json`));
  }
  return {
    manifest,
    ...(options.name === undefined ? {} : { name: options.name }),
    deduplicated,
  };
}

/** Read and verify a snapshot manifest by named reference or fingerprint. */
export async function inspectWorkspaceSnapshot(
  pmRoot: string,
  target: string,
): Promise<WorkspaceSnapshotManifest> {
  const fingerprint = await resolveSnapshotFingerprint(pmRoot, target);
  const manifest = await readSnapshotJson<WorkspaceSnapshotManifest>(
    path.join(snapshotStore(pmRoot), "objects", fingerprint, "manifest.json"),
    target,
  );
  if (
    manifest.schema !== SNAPSHOT_SCHEMA ||
    manifest.fingerprint !== fingerprint ||
    // A restore writes below these folders.
    !(manifest.linked_packages ?? []).every((folder) => PACKAGE_FOLDER.test(folder))
  ) {
    throw new PmCliError(
      `Snapshot manifest identity mismatch: ${target}`,
      EXIT_CODE.CONFLICT,
      {
        code: "workspace_snapshot_manifest_mismatch",
        required:
          "Use an intact snapshot whose manifest fingerprint matches its object path and which links only installed packages.",
        why: "Content identity must be verified before snapshot data is trusted.",
        examples: ["pm workspace snapshot list --json"],
        nextSteps: ["Inspect or recreate the snapshot before restoring it."],
      },
    );
  }
  return manifest;
}

/** List immutable objects and human-readable named references. */
export async function listWorkspaceSnapshots(pmRoot: string): Promise<{
  objects: WorkspaceSnapshotManifest[];
  references: WorkspaceSnapshotReference[];
}> {
  const store = snapshotStore(pmRoot);
  const objectNames = await readdir(path.join(store, "objects")).catch(
    (error: unknown) => {
      if (
        error instanceof Error &&
        "code" in error &&
        isFileMissingError(error)
      ) {
        return [];
      }
      throw error;
    },
  );
  const referenceNames = await readdir(path.join(store, "refs")).catch(
    (error: unknown) => {
      if (
        error instanceof Error &&
        "code" in error &&
        isFileMissingError(error)
      ) {
        return [];
      }
      throw error;
    },
  );
  return {
    objects: await Promise.all(
      objectNames
        .filter((name) => /^[a-f0-9]{64}$/.test(name))
        .sort()
        .map((name) => inspectWorkspaceSnapshot(pmRoot, name)),
    ),
    references: await Promise.all(
      referenceNames
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map(
          async (name) =>
            JSON.parse(
              await readFile(path.join(store, "refs", name), "utf8"),
            ) as WorkspaceSnapshotReference,
        ),
    ),
  };
}

/** Compute the exact authoritative and history impact of restoring a snapshot. */
export async function planWorkspaceSnapshotRestore(
  pmRoot: string,
  target: string,
): Promise<WorkspaceSnapshotRestorePlan> {
  const targetManifest = await inspectWorkspaceSnapshot(pmRoot, target);
  const { manifest: currentManifest, contents: currentContentList } =
    await buildManifest(pmRoot);
  const currentContents = new Map(
    currentManifest.files.map((file, index) => [
      file,
      currentContentList[index]!,
    ]),
  );
  const targetContents = await snapshotContents(
    path.join(
      snapshotStore(pmRoot),
      "objects",
      targetManifest.fingerprint,
      "files",
    ),
    targetManifest.files,
  );
  const currentFiles = new Set(currentManifest.files);
  const targetFiles = new Set(targetManifest.files);
  const changedFiles = new Set([...currentFiles, ...targetFiles]);
  for (const file of changedFiles) {
    const currentContent = currentContents.get(file);
    const targetContent = targetContents.get(file);
    if (
      currentContent !== undefined &&
      targetContent !== undefined &&
      currentContent.equals(targetContent)
    ) {
      changedFiles.delete(file);
    }
  }
  const affectedHistoryStreams = currentManifest.files
    .filter((file) => file.startsWith("history/") && file.endsWith(".jsonl"))
    .map((file) => {
      const currentEntries = lineCount(currentContents.get(file));
      const targetEntries = lineCount(targetContents.get(file));
      return {
        path: file,
        current_entries: currentEntries,
        target_entries: targetEntries,
        removed_entries: Math.max(0, currentEntries - targetEntries),
      };
    })
    .filter((entry) => entry.removed_entries > 0)
    .sort((left, right) => left.path.localeCompare(right.path));
  const [currentLinks, targetLinks] = [currentManifest, targetManifest].map((manifest) => manifest.linked_packages ?? []) as [string[], string[]];
  return {
    target_fingerprint: targetManifest.fingerprint,
    current_fingerprint: currentManifest.fingerprint,
    changed_file_count: changedFiles.size,
    changed_package_links: [...currentLinks.filter((folder) => !targetLinks.includes(folder)), ...targetLinks.filter((folder) => !currentLinks.includes(folder))].sort((left, right) => left.localeCompare(right)),
    removed_file_count: [...currentFiles].filter(
      (file) => !targetFiles.has(file),
    ).length,
    added_file_count: [...targetFiles].filter((file) => !currentFiles.has(file))
      .length,
    removed_item_count: [...currentFiles].filter(
      (file) => file.endsWith(".toon") && !targetFiles.has(file),
    ).length,
    affected_history_stream_count: affectedHistoryStreams.length,
    removed_history_entry_count: affectedHistoryStreams.reduce(
      (total, entry) => total + entry.removed_entries,
      0,
    ),
    affected_history_streams: affectedHistoryStreams,
    changes_authoritative_state:
      currentManifest.fingerprint !== targetManifest.fingerprint,
  };
}

/** Link the packages that had a link in the snapshot to the running pm, as their install did. */
async function linkRestoredPackages(staging: string, linkedPackages: readonly string[]): Promise<void> {
  if (linkedPackages.length === 0) return;
  const { ensureInstalledExtensionSdkLink } = await import("./extension/install-runtime.js");
  for (const folder of linkedPackages) await ensureInstalledExtensionSdkLink(path.join(staging, folder));
}

/**
 * Atomically replace tracker state with an audited, reversible snapshot.
 *
 * The caller must explicitly confirm the whole-workspace mutation. The current
 * state is captured as an immutable recovery object before staging begins, and
 * the staged `_workspace` stream receives the restore event before activation.
 */
export async function restoreWorkspaceSnapshotWithRecovery(
  pmRoot: string,
  target: string,
  options: RestoreWorkspaceSnapshotOptions = {},
): Promise<RestoreWorkspaceSnapshotResult> {
  if (options.force !== true) {
    throw new PmCliError(
      "Workspace snapshot restore requires explicit force confirmation; inspect the impact with planWorkspaceSnapshotRestore or pm workspace snapshot restore <target> --dry-run, then retry with force",
      EXIT_CODE.USAGE,
      {
        code: "workspace_snapshot_force_required",
        required:
          "Preview the destructive impact, then explicitly confirm the restore.",
        why: "A restore replaces the complete authoritative tracker state.",
        examples: [
          `pm workspace snapshot restore ${target} --dry-run --json`,
          `pm workspace snapshot restore ${target} --force --json`,
        ],
        nextSteps: ["Review the dry-run counts before retrying with --force."],
        recovery: {
          suggested_retry: `pm workspace snapshot restore ${target} --dry-run --json`,
        },
      },
    );
  }
  const author = options.author?.trim() || "pm-sdk";
  const lockTtlSeconds = options.lockTtlSeconds ?? 60;
  const lockWaitMs = options.lockWaitMs ?? 5_000;
  const workspaceLease = await acquireCoordinatorLease(pmRoot, lockTtlSeconds, author, lockWaitMs);
  const releaseWorkspaceLock = workspaceLease.release;
  const heartbeat = new WorkspaceLockHeartbeat(
    getLockPath(pmRoot, WORKSPACE_TRANSACTION_LOCK_ID),
    author,
    lockTtlSeconds,
  );
  heartbeat.start();
  await heartbeat.refreshNow();
  let staging: string | undefined;
  let swapStarted = false;
  let heartbeatStopped = false;
  try {
    const plan = await planWorkspaceSnapshotRestore(pmRoot, target);
    const manifest = await inspectWorkspaceSnapshot(pmRoot, target);
    const recovery = await createWorkspaceSnapshot(pmRoot);
    const fingerprint = manifest.fingerprint;
    const store = snapshotStore(pmRoot);
    const source = path.join(store, "objects", fingerprint, "files");
    const parent = path.dirname(pmRoot);
    const base = path.basename(pmRoot);
    staging = path.join(parent, `.${base}.restore-${crypto.randomUUID()}`);
    const backup = path.join(parent, `.${base}.backup-${crypto.randomUUID()}`);
    await withSnapshotFilesystemGuard("restore_stage", async () => {
      await mkdir(staging as string, { recursive: true });
      await cp(source, staging as string, { recursive: true, force: false });
      await mkdir(path.join(staging as string, "runtime"), { recursive: true });
      await cp(store, path.join(staging as string, WORKSPACE_SNAPSHOT_FOLDER), {
        recursive: true,
        force: false,
      });
      await linkRestoredPackages(staging as string, manifest.linked_packages ?? []);
    });
    const audit = await appendWorkspaceAuditEvent({
      pmRoot: staging,
      op: "workspace_snapshot_restore",
      author,
      message:
        options.message ??
        `Restore workspace snapshot ${fingerprint}; recovery snapshot ${recovery.manifest.fingerprint}`,
      context: {
        target_fingerprint: fingerprint,
        pre_restore_fingerprint: recovery.manifest.fingerprint,
        changed_file_count: plan.changed_file_count,
        removed_file_count: plan.removed_file_count,
        removed_item_count: plan.removed_item_count,
        affected_history_stream_count: plan.affected_history_stream_count,
        removed_history_entry_count: plan.removed_history_entry_count,
      },
      lockTtlSeconds,
      lockWaitMs,
    });
    const auditHistoryPath = path
      .relative(staging, audit.historyPath)
      .replaceAll("\\", "/");
    await heartbeat.stop();
    heartbeatStopped = true;
    const stagedWorkspaceLock = getLockPath(staging, WORKSPACE_TRANSACTION_LOCK_ID);
    const stagedRoot = staging;
    // Copying the lock and swapping the root replace the live lock file, so
    // both run inside the lease fence: a lost lease refuses with lock_lost
    // instead of republishing stale lock bytes over a newer owner.
    await workspaceLease.fence(async () => {
      await mkdir(path.dirname(stagedWorkspaceLock), { recursive: true });
      await writeFile(
        stagedWorkspaceLock,
        await readFile(getLockPath(pmRoot, WORKSPACE_TRANSACTION_LOCK_ID)),
        { flag: "wx" },
      );
      swapStarted = true;
      await swapWorkspaceSnapshotRootWithActivation(
        stagedRoot,
        pmRoot,
        backup,
        DEFAULT_ATOMIC_OPERATIONS,
        async () => {
          heartbeat.start();
          heartbeatStopped = false;
          await heartbeat.refreshNow();
        },
      );
    });
    await heartbeat.stop();
    heartbeatStopped = true;
    return {
      manifest,
      plan,
      recovery_fingerprint: recovery.manifest.fingerprint,
      audit_history_path: auditHistoryPath,
      audit_operation: "workspace_snapshot_restore",
    };
  } catch (error: unknown) {
    if (staging !== undefined && !swapStarted) {
      await Promise.allSettled([rm(staging, { recursive: true, force: true })]);
    }
    throw error;
  } finally {
    try {
      if (!heartbeatStopped) await heartbeat.stop();
    } catch {
      // A body failure already owns the outcome; lease cleanup must not mask it.
    } finally {
      await releaseWorkspaceLock();
    }
  }
}

/**
 * Restore a snapshot through the backward-compatible SDK signature.
 *
 * Existing callers retain the manifest return contract while every restore now
 * captures a recovery snapshot and writes a durable audit event. New callers
 * that need impact, recovery, and audit coordinates should use
 * `restoreWorkspaceSnapshotWithRecovery`.
 */
export async function restoreWorkspaceSnapshot(
  pmRoot: string,
  target: string,
): Promise<WorkspaceSnapshotManifest> {
  return (
    await restoreWorkspaceSnapshotWithRecovery(pmRoot, target, {
      force: true,
      message: "Restore requested through the compatibility SDK signature",
    })
  ).manifest;
}

/** Delete a named reference, or an unreferenced immutable object fingerprint. */
export async function deleteWorkspaceSnapshot(
  pmRoot: string,
  target: string,
): Promise<{ deleted: "reference" | "object"; target: string }> {
  validateSnapshotTarget(target);
  const store = snapshotStore(pmRoot);
  if (!/^[a-f0-9]{64}$/.test(target)) {
    await removeSnapshotEntry(
      path.join(store, "refs", `${target}.json`),
      target,
      false,
    );
    return { deleted: "reference", target };
  }
  const { references } = await listWorkspaceSnapshots(pmRoot);
  if (references.some((reference) => reference.fingerprint === target)) {
    throw new Error(`Snapshot object ${target} is still referenced`);
  }
  await removeSnapshotEntry(path.join(store, "objects", target), target, true);
  return { deleted: "object", target };
}
