/**
 * @module core/store/index-build-leftovers
 *
 * Names the temporary database an index is built in after the process that
 * builds it, so that a later build and `pm gc` can tell a build that runs from
 * one that was stopped and never removed its file (pm-query-index-build-leftovers).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isFileMissingError } from "../fs/fs-utils.js";
import { captureProcessIdentity, inspectProcessOwner, readHostIdentity } from "../shared/process-identity.js";

/** Databases in `runtime/` that are built beside their place and then renamed to it. */
const BUILT_INDEXES = ["metadata-query-index.sqlite", "history-event-index.sqlite"] as const;

/** `<index>.<pid>-<start>-<host>.<uuid>.tmp`, with a journal beside it. An earlier pm wrote no process into the name. */
const TEMPORARY_NAME = /^(?<index>.+\.sqlite)(?:\.(?<pid>\d+)-(?<start>\d*)-(?<host>[0-9a-f]*))?\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp(?:-journal|-wal|-shm)?$/u;

/** No build takes this long, so a file nobody changed since is left over, also where its process cannot be looked up. */
const UNKNOWN_OWNER_RETENTION_MS = 24 * 60 * 60 * 1_000;

/** The start of a host identity, enough to tell hosts apart: the whole digest makes a name some file systems refuse. */
const hostInName = (host: string): string => host.slice(0, 16);

/** Path for a new build of an index, which names this process. */
export async function indexBuildPath(targetPath: string): Promise<string> {
  const { host_identity: host = "", pid, process_start_identity: start = "" } = await captureProcessIdentity();
  return `${targetPath}.${pid}-${start}-${hostInName(host)}.${randomUUID()}.tmp`;
}

/** Whether nobody builds in a temporary file any more: its process has ended, or nothing can be known about it and it is a day old. */
async function isAbandoned(file: string, groups: Partial<Record<string, string>>): Promise<boolean> {
  const host = (await readHostIdentity()) ?? "";
  // A name of another host, or without one, leaves the owner unknown.
  const owner = await inspectProcessOwner({ pid: Number(groups.pid), process_start_identity: groups.start, host_identity: groups.host === hostInName(host) ? host : undefined });
  if (owner !== "unknown") return owner === "dead";
  return Date.now() - (await fs.stat(file)).mtimeMs > UNKNOWN_OWNER_RETENTION_MS;
}

/** What stopped builds left in the `runtime` folder of a tracker, by name; and the files of builds that still run. */
export interface IndexBuildFiles {
  /** Files of builds whose process is gone. */
  abandoned: string[];
  /** Files of a build that runs, or may run. */
  active: string[];
}

/** Find the temporary files of index builds in a tracker. Whether its `runtime` folder leads out of it is for the caller to check. */
export async function findIndexBuildFiles(pmRoot: string): Promise<IndexBuildFiles> {
  const directory = path.join(pmRoot, "runtime");
  const files: IndexBuildFiles = { abandoned: [], active: [] };
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (isFileMissingError(error)) return [];
    throw error;
  });
  for (const entry of entries) {
    const groups = TEMPORARY_NAME.exec(entry.name)?.groups;
    if (!entry.isFile() || groups === undefined || !BUILT_INDEXES.some((index) => index === groups.index)) continue;
    // A build that ends meanwhile takes its file along.
    const abandoned = await isAbandoned(path.join(directory, entry.name), groups).catch(() => undefined);
    if (abandoned !== undefined) files[abandoned ? "abandoned" : "active"].push(entry.name);
  }
  files.abandoned.sort();
  files.active.sort();
  return files;
}

/** Whether runtime/ exists but is not a real directory (a symbolic link, junction or file). */
export async function isRedirectedRuntimeDirectory(pmRoot: string): Promise<boolean> {
  try {
    return !(await fs.lstat(path.join(pmRoot, "runtime"))).isDirectory();
  } catch (error: unknown) {
    if (isFileMissingError(error)) return false;
    throw error;
  }
}

/**
 * Remove what stopped builds left behind, in a `runtime` folder that is the own one of the tracker. A failure leaves the
 * files for the next build or for `pm gc`.
 */
export async function removeAbandonedIndexBuilds(pmRoot: string): Promise<void> {
  const listAbandoned = async (): Promise<string[]> => ((await isRedirectedRuntimeDirectory(pmRoot)) ? [] : (await findIndexBuildFiles(pmRoot)).abandoned);
  const abandoned = await listAbandoned().catch(() => []);
  await Promise.allSettled(abandoned.map((name) => fs.rm(path.join(pmRoot, "runtime", name), { force: true })));
}
