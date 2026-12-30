/**
 * @module sdk/extension/install-runtime
 *
 * Provides cross-platform extension copy safety and owner-bound install locks.
 */
import { withHostEnvironmentBoundary } from "../../core/fs/host-environment-errors.js";
import { includesExtensionCopyPath } from "./copy-scope.js";
import type { PublishedFiles } from "./published-files.js";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isFileAbsentError, pathExists } from "../../core/fs/fs-utils.js";
import { isPathWithinDirectory } from "../../core/fs/path-utils.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolvePmPackageRootFromModule } from "../../core/packages/root.js";
import { nowIso } from "../../core/shared/time.js";

const EXTENSION_INSTALL_COPY_ATTEMPTS = 3;
const EXTENSION_INSTALL_LOCK_ATTEMPTS = 120;
const EXTENSION_INSTALL_LOCK_DELAY_MS = 250;
const EXTENSION_INSTALL_LOCK_STALE_MS = 120_000;
const RETRIABLE_EXTENSION_INSTALL_COPY_CODES = new Set([
  "EEXIST",
  "ENOTEMPTY",
  "ENOENT",
]);

interface ExtensionInstallLockOwner {
  pid: number;
  token: string;
  created_at: string;
  destination: string;
}

/** Retry and lease timing overrides for one extension install lock. */
export interface ExtensionInstallLockOptions {
  /** Maximum lock-acquisition attempts. */
  attempts?: number;
  /** Delay between contended acquisition attempts. */
  delay_ms?: number;
  /** Age after which an unchanged owner lease can be reclaimed. */
  stale_ms?: number;
  /** Lease heartbeat interval while the operation runs. */
  heartbeat_ms?: number;
}

/** Return an errno-style code from an unknown failure when one is present. */
const errnoCode = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error
    ? (error as { code?: unknown }).code
    : undefined;

/** Identify transient copy races that are safe to retry during extension installation. */
export const isRetriableExtensionInstallCopyError = (error: unknown): boolean =>
  RETRIABLE_EXTENSION_INSTALL_COPY_CODES.has(String(errnoCode(error)));

/** Test an unknown failure against one expected errno-style code. */
export const isErrnoCode = (error: unknown, code: string): boolean =>
  errnoCode(error) === code;

/** Delay an extension filesystem retry without blocking the event loop. */
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Ensure an installed extension carries an ESM package boundary marker. */
export const ensureExtensionModuleTypeMarker = async (
  destinationDirectory: string,
): Promise<void> => {
  const markerPath = path.join(destinationDirectory, "package.json");
  if (await pathExists(markerPath)) {
    return;
  }
  await fs.writeFile(
    markerPath,
    `${JSON.stringify({ type: "module" }, null, 2)}\n`,
    "utf8",
  );
};

/**
 * Link an installed extension to the exact host SDK that activated it.
 *
 * Extension directories are copied out of their package root, so ordinary
 * package-manager dependency ancestry no longer exists after installation.
 * Installing this local link restores standard Node package resolution for
 * `@unbrained/pm-cli/sdk` and its public subpaths without environment-specific
 * absolute imports or duplicated runtime loaders.
 */
export const ensureInstalledExtensionSdkLink = async (
  destinationDirectory: string,
): Promise<void> => {
  const hostPackageRoot = resolvePmPackageRootFromModule(import.meta.url, [
    "../../..",
  ]);
  const scopedDirectory = path.join(
    destinationDirectory,
    "node_modules",
    "@unbrained",
  );
  const linkPath = path.join(scopedDirectory, "pm-cli");
  await fs.mkdir(scopedDirectory, { recursive: true });
  await fs.rm(linkPath, { recursive: true, force: true });
  await fs.symlink(
    hostPackageRoot,
    linkPath,
    process.platform === "win32" ? "junction" : "dir",
  );
};

/** Resolve a possibly partial extension destination through every existing symlink segment. */
export const resolveCanonicalExtensionInstallDestination = async (
  destinationDirectory: string,
): Promise<string> => {
  const resolvedDestination = path.resolve(destinationDirectory);
  const destinationParent = path.dirname(resolvedDestination);
  const destinationRoot = path.parse(destinationParent).root;
  let canonicalDestinationParent = await fs
    .realpath(destinationRoot)
    .catch(() => destinationRoot);
  const relativeDestinationParent = path.relative(
    destinationRoot,
    destinationParent,
  );
  const destinationSegments =
    relativeDestinationParent === ""
      ? []
      : relativeDestinationParent.split(path.sep);
  for (const [index, segment] of destinationSegments.entries()) {
    const candidate = path.join(canonicalDestinationParent, segment);
    try {
      canonicalDestinationParent = await fs.realpath(candidate);
    } catch {
      canonicalDestinationParent = path.join(
        canonicalDestinationParent,
        ...destinationSegments.slice(index),
      );
      break;
    }
  }
  return path.join(
    canonicalDestinationParent,
    path.basename(resolvedDestination),
  );
};

/**
 * The place an absolute link leads to, spelled below the resolved folder of a package,
 * or undefined when it leads elsewhere. The link can name that folder through a linked
 * parent, as every temporary folder on macOS is; the outermost folder that is the
 * package then counts, and the rest of the path is read as it is written.
 */
const locateInPackage = async (source: string, target: string): Promise<string | undefined> => {
  if (isPathWithinDirectory(source, target)) return target;
  const { root } = path.parse(target);
  let folder = root;
  for (const segment of target.slice(root.length).split(path.sep)) {
    folder = path.join(folder, segment);
    if ((await fs.realpath(folder).catch(() => undefined)) === source) return path.join(source, path.relative(folder, target));
  }
  return undefined;
};

/**
 * Whether a link leads to something the copy leaves out, under another name: through a
 * second link, or in another spelling where the file system ignores case. The link of the
 * source decides it, as it stands: the links of the copy lead elsewhere until all of them
 * are rewritten, and a target that goes back over a link means another place once shortened.
 */
const leadsToLeftOut = async (source: string, link: string, includes: (sourcePath: string) => boolean): Promise<boolean> => {
  const place = await fs.realpath(link).catch(() => link);
  return isPathWithinDirectory(source, place) && !includes(place);
};

/** Replace a copied link. Its folder can be read-only like the one it was copied from, and is again afterwards. */
const relink = async (link: string, target: string): Promise<void> => {
  const folder = path.dirname(link);
  const { mode } = await fs.stat(folder);
  await fs.chmod(folder, mode | 0o200);
  try {
    await fs.rm(link);
    await fs.symlink(target, link);
  } finally {
    await fs.chmod(folder, mode);
  }
};

/**
 * Copy a package so that its links into itself, such as the ones npm puts into
 * `node_modules/.bin`, lead into the copy. A plain copy lets them lead back into the
 * source, and an install removes the folder it downloaded a package to.
 */
const copyKeepingInnerLinks = async (
  copyDirectory: typeof fs.cp,
  source: string,
  destination: string,
  includes: (sourcePath: string) => boolean,
): Promise<void> => {
  const links: string[] = [];
  await copyDirectory(source, destination, {
    recursive: true,
    force: true,
    filter: (sourcePath) => {
      const candidate = path.resolve(sourcePath);
      if (!includes(candidate)) return false;
      if (lstatSync(candidate).isSymbolicLink()) links.push(candidate);
      return true;
    },
  });
  for (const link of links) {
    const text = await fs.readlink(link);
    // An absolute path that goes back over a link says something else once it is shortened, so it stays.
    if (path.isAbsolute(text) && path.normalize(text) !== text) continue;
    const target = path.isAbsolute(text) ? await locateInPackage(source, text) : path.resolve(path.dirname(link), text);
    if (target === undefined || !isPathWithinDirectory(source, target) || !includes(target) || await leadsToLeftOut(source, link, includes)) continue;
    const copied = path.join(destination, path.relative(source, link));
    // The copy has the shape of the source, so a relative link means the same in it as it stands.
    await relink(copied, path.isAbsolute(text) ? path.relative(path.dirname(link), target) || "." : text);
  }
};

/**
 * Copy the files npm publishes, each to the path npm lists. A package manager may link a
 * bundled package to its store; an archive holds the files themselves, and so does the
 * copy, which then works without its source. A file that is gone by now fails the copy, as
 * the install would otherwise replace a working extension with an incomplete one.
 */
const copyPublishedFiles = async (
  source: string,
  destination: string,
  published: PublishedFiles,
  includes: (sourcePath: string) => boolean,
): Promise<void> => {
  await fs.mkdir(destination, { recursive: true });
  for (const file of published.files) {
    const segments = file.split("/");
    const candidate = path.join(source, ...segments);
    if (!includes(candidate)) continue;
    const target = path.join(destination, ...segments);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(candidate, target);
  }
};

/** Copy an extension without recursively copying a destination nested below its source. */
export const copyExtensionDirectoryWithoutSelfNesting = async (
  sourceDirectory: string,
  destinationDirectory: string,
  copyDirectory: typeof fs.cp,
  temporaryDirectory = os.tmpdir(),
  skipDependencies?: boolean,
  published?: PublishedFiles,
): Promise<void> => withHostEnvironmentBoundary("extension_install_copy", async () => {
  const resolvedSource = path.resolve(sourceDirectory);
  const canonicalSource = await fs
    .realpath(resolvedSource)
    .catch(() => resolvedSource);
  const canonicalDestination =
    await resolveCanonicalExtensionInstallDestination(destinationDirectory);
  if (canonicalSource === canonicalDestination) {
    return;
  }
  if (published !== undefined) {
    const nested = isPathWithinDirectory(canonicalSource, canonicalDestination);
    await copyPublishedFiles(canonicalSource, destinationDirectory, published, (candidate) =>
      includesExtensionCopyPath(canonicalSource, canonicalDestination, candidate, nested));
    return;
  }
  if (!isPathWithinDirectory(canonicalSource, canonicalDestination)) {
    await copyKeepingInnerLinks(copyDirectory, canonicalSource, destinationDirectory, (candidate) =>
      includesExtensionCopyPath(canonicalSource, canonicalDestination, candidate, false, skipDependencies));
    return;
  }


  const systemTempDirectory = await fs
    .realpath(path.resolve(temporaryDirectory))
    .catch(() =>
      resolveCanonicalExtensionInstallDestination(temporaryDirectory),
    );
  const stagingBase = isPathWithinDirectory(
    canonicalSource,
    systemTempDirectory,
  )
    ? path.dirname(canonicalSource)
    : systemTempDirectory;
  if (isPathWithinDirectory(canonicalSource, stagingBase)) {
    throw new PmCliError(
      `Extension source "${sourceDirectory}" contains its install destination and no external staging directory is available. Install a narrower package directory instead.`,
      EXIT_CODE.USAGE,
      { code: "extension_install_source_contains_destination" },
    );
  }
  const stagingRoot = await fs.mkdtemp(
    path.join(stagingBase, "pm-extension-copy-"),
  );
  const stagedDirectory = path.join(stagingRoot, "extension");
  try {
    await copyKeepingInnerLinks(copyDirectory, canonicalSource, stagedDirectory, (candidate) =>
      includesExtensionCopyPath(canonicalSource, canonicalDestination, candidate, true, skipDependencies));
    await copyDirectory(stagedDirectory, destinationDirectory, {
      recursive: true,
      force: true,
      verbatimSymlinks: true,
    });
  } finally {
    await fs.rm(stagingRoot, { recursive: true, force: true });
  }
});

/** Copy one extension directory with bounded transient-race retries. `skipDependencies` leaves out `node_modules`; `published` takes only the files npm publishes. */
export const copyExtensionDirectoryForInstall = async (
  sourceDirectory: string,
  destinationDirectory: string,
  copyDirectory: typeof fs.cp = fs.cp,
  skipDependencies?: boolean,
  published?: PublishedFiles,
): Promise<void> => {
  for (
    let attempt = 1;
    attempt <= EXTENSION_INSTALL_COPY_ATTEMPTS;
    attempt += 1
  ) {
    try {
      await withHostEnvironmentBoundary("extension_install_copy", async () => {
        await fs.rm(destinationDirectory, { recursive: true, force: true });
        await copyExtensionDirectoryWithoutSelfNesting(
          sourceDirectory,
          destinationDirectory,
          copyDirectory,
          undefined,
          skipDependencies,
          published,
        );
      });
      return;
    } catch (error: unknown) {
      if (
        !isRetriableExtensionInstallCopyError(error) ||
        attempt === EXTENSION_INSTALL_COPY_ATTEMPTS
      ) {
        throw error;
      }
      await sleep(EXTENSION_INSTALL_LOCK_DELAY_MS);
    }
  }
};

/** Read the unique owner token recorded for one extension scope lock. */
const readExtensionInstallLockOwnerToken = async (
  lockPath: string,
): Promise<string | null> => {
  let ownerContents: string;
  try {
    ownerContents = await fs.readFile(
      path.join(lockPath, "owner.json"),
      "utf8",
    );
  } catch (error: unknown) {
    if (!isFileAbsentError(error)) throw error;
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(ownerContents);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || !("token" in parsed)) {
    return null;
  }
  const token = (parsed as { token?: unknown }).token;
  return typeof token === "string" && token.length > 0 ? token : null;
};

/** Remove an extension scope lock only while its persisted owner token still matches. */
const removeExtensionInstallLockIfOwned = async (
  lockPath: string,
  ownerToken: string,
): Promise<boolean> => {
  const currentOwnerToken = await readExtensionInstallLockOwnerToken(lockPath);
  if (currentOwnerToken !== ownerToken) {
    return false;
  }
  await fs.rm(lockPath, { recursive: true, force: true });
  return true;
};

/** Reclaim an expired extension scope lock when its persisted owner remains unchanged. */
const reclaimStaleExtensionInstallLock = async (
  lockPath: string,
  staleMs: number,
): Promise<boolean> => {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(lockPath);
  } catch {
    return false;
  }
  if (Date.now() - stat.mtimeMs <= staleMs) {
    return false;
  }
  const staleOwnerToken = await readExtensionInstallLockOwnerToken(lockPath);
  if (staleOwnerToken === null) {
    await fs.rm(lockPath, { recursive: true, force: true });
    return true;
  }
  return removeExtensionInstallLockIfOwned(lockPath, staleOwnerToken);
};

/** Start an owner-bound lease heartbeat and return an async stop barrier. */
const startExtensionInstallLockHeartbeat = (
  lockPath: string,
  ownerToken: string,
  intervalMs: number,
): (() => Promise<void>) => {
  let heartbeat = Promise.resolve();
  const timer = setInterval(() => {
    heartbeat = heartbeat
      .then(async () => {
        if (
          (await readExtensionInstallLockOwnerToken(lockPath)) !== ownerToken
        ) {
          return;
        }
        const heartbeatAt = new Date();
        await fs.utimes(lockPath, heartbeatAt, heartbeatAt);
      })
      .catch(() => undefined);
  }, intervalMs);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await heartbeat;
  };
};

/** Create one owner-bound extension install lock, removing partial state on failure. */
const createExtensionInstallLock = async (
  lockPath: string,
  owner: ExtensionInstallLockOwner,
): Promise<void> => {
  await fs.mkdir(lockPath);
  try {
    await fs.writeFile(
      path.join(lockPath, "owner.json"),
      `${JSON.stringify(owner, null, 2)}\n`,
      "utf8",
    );
  } catch (error: unknown) {
    await fs.rm(lockPath, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
};

/** Retry owner-bound extension lock acquisition while reclaiming stale owners. */
const acquireExtensionInstallLock = async (
  lockPath: string,
  owner: ExtensionInstallLockOwner,
  attempts: number,
  delayMs: number,
  staleMs: number,
): Promise<boolean> => {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await createExtensionInstallLock(lockPath, owner);
      return true;
    } catch (error: unknown) {
      if (!isErrnoCode(error, "EEXIST")) {
        throw error;
      }
      if (await reclaimStaleExtensionInstallLock(lockPath, staleMs)) {
        attempt -= 1;
      } else {
        await sleep(delayMs);
      }
    }
  }
  return false;
};

/** Hold an owner-bound install lease and translate host faults from acquisition through operation and cleanup. */
export const withExtensionInstallLock = async <T>(
  settingsRoot: string,
  destinationDirectoryName: string,
  run: () => Promise<T>,
  options?: ExtensionInstallLockOptions,
): Promise<T> => withHostEnvironmentBoundary("extension_install", async () => {
  const lockRoot = path.join(
    settingsRoot,
    "runtime",
    "extension-install-locks",
  );
  const lockPath = path.join(lockRoot, "scope.lock");
  await fs.mkdir(lockRoot, { recursive: true });
  const {
    attempts: rawAttempts = EXTENSION_INSTALL_LOCK_ATTEMPTS,
    delay_ms: rawDelayMs = EXTENSION_INSTALL_LOCK_DELAY_MS,
    stale_ms: rawStaleMs = EXTENSION_INSTALL_LOCK_STALE_MS,
    heartbeat_ms: rawHeartbeatMs,
  } = options ?? {};
  if (
    ![rawAttempts, rawDelayMs, rawStaleMs, rawHeartbeatMs]
      .filter((value): value is number => value !== undefined)
      .every(Number.isFinite)
  ) {
    throw new PmCliError(
      "Extension install lock timings must be finite numbers.",
      EXIT_CODE.USAGE,
    );
  }
  const attempts = Math.max(1, Math.floor(rawAttempts));
  const delayMs = Math.max(0, Math.floor(rawDelayMs));
  const staleMs = Math.floor(rawStaleMs);
  const heartbeatMs = Math.floor(rawHeartbeatMs ?? staleMs / 3);
  if (staleMs <= 0 || heartbeatMs <= 0 || heartbeatMs >= staleMs) {
    throw new PmCliError(
      "Extension install lock timings require stale_ms > 0 and 0 < heartbeat_ms < stale_ms.",
      EXIT_CODE.USAGE,
    );
  }
  const owner: ExtensionInstallLockOwner = {
    pid: process.pid,
    token: randomUUID(),
    created_at: nowIso(),
    destination: destinationDirectoryName,
  };
  const acquired = await acquireExtensionInstallLock(
    lockPath,
    owner,
    attempts,
    delayMs,
    staleMs,
  );
  if (!acquired) {
    throw new PmCliError(
      `Timed out waiting for extension install lock for "${destinationDirectoryName}".`,
      EXIT_CODE.CONFLICT,
    );
  }

  const stopHeartbeat = startExtensionInstallLockHeartbeat(
    lockPath,
    owner.token,
    heartbeatMs,
  );
  let operationSucceeded = false;
  try {
    const result = await run();
    operationSucceeded = true;
    return result;
  } finally {
    await stopHeartbeat();
    await removeExtensionInstallLockIfOwned(lockPath, owner.token).catch(
      (error: unknown) => {
        if (operationSucceeded) throw error;
      },
    );
  }
});
